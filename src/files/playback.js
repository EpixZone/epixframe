import {addControls} from "./controls.js";
import {bytes, drawChunks, drawSpark, health, legend, peerLines, rows} from "./diagnostics.js";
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
    const list = peerLines(snapshot.stats);
    const caption = !list.length && snapshot.complete ? "No peer needed for playback." : "No active peer data.";
    peers.replaceChildren(part("list-title", "strong", "Peers · " + list.length),
      ...(list.length ? list : [caption]).map(line => part("peer", "span", line)));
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
  const bar = part("transfer");
  const bars = part("signal");
  bars.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i++) bars.append(document.createElement("i"));
  const text = part("summary");
  const toggle = part("transfer-toggle", "button", "Transfer");
  toggle.setAttribute("aria-expanded", "false");
  const details = buildPanel(transfer);
  const heading = part("transfer-heading");
  heading.append(bars, text, toggle);
  bar.append(heading, strip, details.panel);
  shell.append(bar);
  return {strip, bars, text, toggle, ...details};
}

function setSummary(ui, snapshot, state) {
  const summary = chunkLabel(snapshot) + " · " + bytes(snapshot.have);
  if (ui.text.textContent !== summary) ui.text.textContent = summary;
  const title = snapshot.complete ? "Downloaded" : "On device";
  ui.strip.setAttribute("aria-label", title + " " + summary);
  ui.strip.title = title + " " + bytes(snapshot.have) + " / " + bytes(snapshot.size);
  ui.bars.title = state.note;
  for (let i = 0; i < 4; i++) ui.bars.children[i].classList.toggle("lit", i < state.bars);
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
    setSummary(ui, snapshot, state);
    drawChunks(ui.strip, snapshot.map, offset() / transfer.size);
    if (!ui.panel.hidden) ui.update(snapshot, state, history, rate);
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
    await transfer.sample(offset);
    if (signal.aborted || !visible || document.hidden) return;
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

  ui.toggle.addEventListener("click", () => {
    ui.panel.hidden = !ui.panel.hidden;
    ui.toggle.setAttribute("aria-expanded", String(!ui.panel.hidden));
    paint();
    if (ui.panel.hidden && transfer.complete) stopTimer();
    else void poll();
  }, {signal});
  function resume() {
    paint();
    if (!transfer.complete || !ui.panel.hidden || transfer.sampledIndex === undefined) void poll();
  }
  function repaint() {
    cancelAnimationFrame(redraw);
    redraw = requestAnimationFrame(paint);
  }
  transfer.changed = () => {
    repaint();
    if (transfer.loading !== undefined && !transfer.complete && !timer) void poll();
  };
  player.addEventListener("timeupdate", repaint, {signal});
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
