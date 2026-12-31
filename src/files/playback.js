import {addControls} from "./controls.js";
import {bytes, drawChunks, drawSpark, health, legend, peerRows, rows} from "./diagnostics.js";
import {playbackOffset} from "./transfer.js";

function part(name, tag = "span", label = "") {
  const el = document.createElement(tag);
  el.className = "ep-" + name;
  if (tag === "button") el.type = "button";
  if (label) el.textContent = label;
  return el;
}

function chunkLabel(stats) {
  const {map, groups, complete} = stats;
  if (!groups) return complete ? "Downloaded" : "Downloading";
  if (groups > map.length && !complete) return groups + " chunks · " + Math.floor(100 * stats.have / stats.size) + "%";
  const count = complete ? groups : map.split("h").length - 1;
  return count + " / " + groups + (groups === 1 ? " chunk" : " chunks");
}

function showPeers(peers, snapshot) {
  const list = peerRows(snapshot);
  peers.replaceChildren(part("list-title", "strong", "Peers · " + list.length));
  if (!list.length) {
    const caption = snapshot.complete ? "No peer needed for playback." : "No active peer data.";
    peers.append(part("peer", "span", caption));
  }
  for (const {label, map, amount, details} of list) {
    const row = part("peer");
    row.append(part("value", "strong", label));
    peers.append(row);
    if (map) {
      const strip = part("peer-map", "canvas");
      strip.height = 18;
      strip.title = amount;
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", label + " · " + amount);
      row.append(strip);
      drawChunks(strip, map);
    }
    row.append(part("peer", "span", details));
  }
  return list.map(({label, details}) => label + " · " + details);
}

function buildPanel(transfer) {
  const panel = part("transfer-panel");
  panel.hidden = true;
  const key = part("legend");
  legend(key);
  const note = part("verdict");
  const grid = part("metrics");
  const spark = part("spark", "canvas");
  spark.height = 74;
  spark.setAttribute("role", "img");
  spark.setAttribute("aria-label", "Recent download rate. The dashed line is the average playback rate needed.");
  const peers = part("peers");
  const copy = part("copy", "button", "Copy stats");
  const footer = part("footer");
  const scope = part("scope");
  footer.append(scope, copy);
  panel.append(key, note, grid, part("chart-title", "span", "Download history · dashed line shows playback needs"), spark, peers, footer);
  const {signal} = transfer;
  let report, feedback;
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(report);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Clipboard blocked";
    }
    clearTimeout(feedback);
    if (!signal.aborted) feedback = setTimeout(() => { copy.textContent = "Copy stats"; }, 2500);
  }, {signal});
  signal.addEventListener("abort", () => clearTimeout(feedback), {once: true});

  function update(snapshot, state, history, rate) {
    note.textContent = state.note;
    const values = rows(snapshot, state, transfer, rate);
    grid.replaceChildren(...values.map(([name, value]) => {
      const item = part("metric");
      item.append(part("label", "span", name), part("value", "b", value));
      return item;
    }));
    const list = showPeers(peers, snapshot);
    const scopeText = transfer.objects ? "Node stats for chunk " + (snapshot.index + 1) + ". " : "";
    scope.textContent = scopeText + (snapshot.stats?.last_error ? "Last transfer reported an error. " : "") +
      "File data is checked against signed hashes.";
    drawSpark(spark, history, state.need);
    report = [state.note, chunkLabel(snapshot), scopeText, ...values.map(row => row.join("  ")), ...list].join("\n");
  }
  return {panel, update};
}

function buildDisplay(shell, transfer) {
  const strip = part("chunks", "canvas");
  strip.height = 28;
  strip.setAttribute("role", "img");
  const bars = part("signal");
  bars.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i++) bars.append(document.createElement("i"));
  const text = part("summary");
  const label = part("state");
  const toggle = part("transfer-toggle", "button");
  toggle.append(bars, label);
  toggle.setAttribute("aria-expanded", "false");
  const tools = shell.querySelector(".ep-tools");
  if (tools) tools.prepend(toggle);
  else shell.append(toggle);
  const details = buildPanel(transfer);
  const close = part("close-transfer", "button", "×");
  close.setAttribute("aria-label", "Close transfer details");
  const heading = part("transfer-heading");
  heading.append(part("list-title", "strong", "Transfer"), text, close);
  details.panel.classList.add("ep-transfer");
  details.panel.prepend(heading, strip);
  shell.append(details.panel);
  return {strip, bars, text, toggle, label, close, ...details};
}

function playbackState(player) {
  if (player.ended) return "Ended";
  if (player.seeking) return "Seeking";
  if (!player.readyState) return "Loading";
  if (player.paused) return "Ready";
  if (player.readyState < 3) return "Buffering";
  return "Playing";
}

function setSummary(ui, snapshot, state, player) {
  const status = playbackState(player);
  if (ui.label.textContent !== status) {
    ui.label.textContent = status;
    ui.toggle.setAttribute("aria-label", status + ". Transfer details");
  }
  ui.toggle.title = "Transfer details · " + state.note;
  ui.toggle.classList.toggle("waiting", status === "Buffering" || status === "Loading");
  for (let i = 0; i < 4; i++) ui.bars.children[i].classList.toggle("lit", i < state.bars);
  if (ui.panel.hidden) return;
  const summary = chunkLabel(snapshot) + " · " + bytes(snapshot.have);
  if (ui.text.textContent !== summary) ui.text.textContent = summary;
  const title = snapshot.complete ? "Downloaded" : "On device";
  ui.strip.setAttribute("aria-label", title + " " + summary);
  ui.strip.title = title + " " + bytes(snapshot.have) + " / " + bytes(snapshot.size);
}

const selection = new WeakMap();

export function switchTransfer(player, transfer) {
  selection.get(player)?.(transfer);
}

function observe(shell, player, transfer) {
  const ui = buildDisplay(shell, transfer);
  const {signal} = transfer;
  const history = [];
  const offset = () => playbackOffset(player, transfer.size);
  let lastSample = performance.now(), previous = 0, rate = 0, timer, redraw;
  let visible = true;
  function paint() {
    if (signal.aborted || document.hidden || !visible) return;
    const snapshot = transfer.snapshot(offset());
    const state = health(snapshot, player);
    setSummary(ui, snapshot, state, player);
    if (ui.panel.hidden) return;
    drawChunks(ui.strip, snapshot.map, offset() / transfer.size);
    ui.update(snapshot, state, history, rate);
  }

  // At most one request runs at once. A fully cached, collapsed player
  // needs no network status loop. Reading stats never asks for more data.
  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  async function poll() {
    stopTimer();
    if (signal.aborted || !visible || document.hidden || transfer.sampling) return;
    const sampled = transfer;
    await sampled.sample(offset);
    if (sampled !== transfer || signal.aborted || !visible || document.hidden) return;
    const now = performance.now();
    if (now - lastSample >= 900) {
      rate = (transfer.delivered - previous) * 1000 / (now - lastSample);
      lastSample = now;
      previous = transfer.delivered;
      history.push(transfer.snapshot(offset()).stats?.rate_in || 0);
      if (history.length > 90) history.shift();
    }
    paint();
    if (!ui.panel.hidden || (!transfer.complete && (!player.paused || transfer.loading !== undefined))) {
      timer = setTimeout(poll, 1000);
    }
  }

  function disclose(open) {
    ui.panel.hidden = !open;
    ui.toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      paint();
      void poll();
    } else {
      if (transfer.complete) stopTimer();
      ui.toggle.focus({preventScroll: true});
    }
  }
  ui.toggle.addEventListener("click", () => disclose(ui.panel.hidden), {signal});
  ui.close.addEventListener("click", () => disclose(false), {signal});
  shell.addEventListener("keydown", event => {
    if (event.key === "Escape" && !ui.panel.hidden) disclose(false);
  }, {signal});
  function resume() {
    paint();
    if (!transfer.complete || !ui.panel.hidden || transfer.sampledIndex === undefined) void poll();
  }
  function repaint() {
    cancelAnimationFrame(redraw);
    redraw = requestAnimationFrame(paint);
  }
  function changed() {
    repaint();
    if (transfer.loading !== undefined && !transfer.complete && !timer) void poll();
  }
  const original = transfer;
  transfer.changed = changed;
  selection.set(player, next => {
    stopTimer();
    transfer.changed = () => {};
    transfer = next ?? original;
    transfer.changed = changed;
    history.length = 0;
    lastSample = performance.now();
    previous = transfer.delivered;
    rate = 0;
    resume();
  });
  for (const name of ["timeupdate", "seeking", "waiting", "playing", "ended"]) {
    player.addEventListener(name, repaint, {signal});
  }
  for (const name of ["loadedmetadata", "seeked", "play", "pause", "ratechange"]) {
    player.addEventListener(name, resume, {signal});
  }
  document.addEventListener("visibilitychange", resume, {signal});
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(repaint) : null;
  resize?.observe(ui.strip);
  const visibility = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    visible = entries.at(-1).isIntersecting;
    if (visible) resume();
  }) : null;
  visibility?.observe(shell);
  signal.addEventListener("abort", () => {
    stopTimer();
    cancelAnimationFrame(redraw);
    resize?.disconnect();
    visibility?.disconnect();
    selection.delete(player);
    transfer.changed = () => {};
  }, {once: true});
  resume();
}

export function mountPlayback(container, type, transfer) {
  const shell = part("shell");
  shell.className = "epix-playback";
  const stage = part("stage");
  const player = document.createElement(type.split("/")[0]);
  player.controls = true;
  player.preload = "metadata";
  player.playsInline = true;
  stage.append(player);
  shell.append(stage);
  container.replaceChildren(shell);
  addControls(shell, player, transfer.signal);
  observe(shell, player, transfer);
  return player;
}
