// Transfer display adapted from the DeFlix EpixPlayer. The node knows what
// is stored, while the browser alone knows which times it can play now.
const colors = {
  h: ["#43d4c6", "Downloaded"], p: ["#258784", "Partial"],
  d: ["#ffc25a", "Downloading"], q: ["#a396ff", "Queued"], ".": ["#435366", "Not yet"]
};
const known = n => Number.isFinite(n) && n >= 0;
const number = n => known(n) ? String(n) : "N/A";
export function bytes(n) {
  if (!known(n)) return "N/A";
  if (n < 1024) return Math.round(n) + " B";
  return n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(2) + " MiB";
}
const rate = n => known(n) ? bytes(n) + "/s" : "N/A";
const secs = n => known(n) ? n.toFixed(1) + " s" : "N/A";

function bufferAhead(player) {
  const t = player.currentTime;
  for (let i = 0; i < player.buffered.length; i++) {
    if (player.buffered.start(i) <= t && player.buffered.end(i) >= t) return player.buffered.end(i) - t;
  }
  return 0;
}

// EpixNet compresses the peer map into at most 100 groups of 16 KiB
// intervals. Map the actual byte sampled, including the short last group,
// back to the same cell. A partial cell cannot prove a hole.
export function coverage(snapshot) {
  const {stats, sampledOffset, chunkSize} = snapshot;
  const size = chunkSize ?? snapshot.size;
  if (!Number.isSafeInteger(sampledOffset) || sampledOffset < 0 || sampledOffset >= size ||
      !Array.isArray(stats?.peers)) return "Unknown";
  const groups = Math.ceil(size / 16384);
  const cells = Math.min(100, groups);
  const group = Math.floor(sampledOffset / 16384);
  const cell = Math.ceil((group + 1) * cells / groups) - 1;
  let partial = false, missing = false;
  for (const peer of stats.peers) {
    const {map} = inventory(peer?.availability, snapshot);
    if (map?.length !== cells) continue;
    if (map[cell] === "h") return "Reported available";
    if (map[cell] === ".") missing = true;
    else partial = true;
  }
  if (partial) return "Uncertain";
  return missing ? "No coverage reported" : "Unknown";
}

function stall(snapshot) {
  const {stats} = snapshot;
  if (stats?.have_ahead === 0 && coverage(snapshot) === "No coverage reported") {
    return "No recent peer report covers the requested range. Wait for another peer or try a different quality.";
  }
  if (stats?.peers_known === 0 && !stats.peers?.length) {
    return "No peers found for this Xite yet. Waiting for a peer with this file.";
  }
  if (stats?.session?.dialed > 0 && stats.session.connected === 0 && stats.session.age < 90) {
    return "The node could not connect to any of the peers it tried. Check your connection.";
  }
}

export function health(snapshot, player) {
  const {stats, complete, ahead} = snapshot;
  const need = player.duration > 0 ? snapshot.size * player.playbackRate / player.duration : null;
  const lead = need && known(ahead) ? ahead / need : null;
  const buffer = bufferAhead(player);
  if (complete) return {bars: 4, need, lead, buffer, note: "Fully downloaded. Playback can continue offline."};
  const slow = known(stats?.rate_in) && stats.rate_in < need * 0.9;
  let bars = [3, 8, 15, 30].filter(bound => lead > bound).length;
  if (slow && bars) bars--;
  const warning = buffer < 5 && !stats?.rate_in && stall(snapshot);
  if (warning) return {bars: 0, note: warning, need, lead, buffer};
  let note = "Waiting for more file data.";
  if (bars >= 2) note = "The download is keeping ahead of playback.";
  else if (slow && buffer < 5) note = "The download is slower than playback. The player may pause to buffer.";
  else if (stats?.rate_in > 0) note = "Downloading more of this file.";
  return {bars, note, need, lead, buffer};
}

// The canvas stays one physical pixel wide per cell or wider. Position
// is a time estimate and moves independently of download progress.
export function drawChunks(strip, map, position) {
  const ctx = strip.getContext("2d");
  if (!ctx) return;
  const w = Math.max(strip.clientWidth * 2, map.length);
  if (strip.width !== w) strip.width = w;
  ctx.clearRect(0, 0, w, strip.height);
  const cell = w / map.length;
  const gap = cell >= 6 ? 2 : 0;
  for (let i = 0; i < map.length; i++) {
    ctx.fillStyle = colors[map[i]][0];
    const start = Math.floor(i * cell);
    ctx.fillRect(start, 3, Math.floor((i + 1) * cell) - start - gap, strip.height - 6);
  }
  if (position === undefined) return;
  const tick = Math.max(0, Math.min(w - 4, Math.round(position * w)));
  ctx.fillStyle = "#102635";
  ctx.fillRect(tick - 2, 0, 8, strip.height);
  ctx.fillStyle = "#fff";
  ctx.fillRect(tick, 0, 4, strip.height);
}

export function legend(container) {
  for (const [color, name] of Object.values(colors)) {
    const label = document.createElement("span");
    const dot = document.createElement("i");
    dot.style.backgroundColor = color;
    label.append(dot, name);
    container.append(label);
  }
}

export function drawSpark(canvas, history, need) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = Math.max(300, canvas.clientWidth * 2), h = canvas.height;
  if (canvas.width !== w) canvas.width = w;
  ctx.clearRect(0, 0, w, h);
  const peak = Math.max(1, need || 0, ...history);
  const step = w / 90;
  history.forEach((sample, index) => {
    const height = Math.round(sample / peak * (h - 6));
    ctx.fillStyle = sample < need ? colors.d[0] : colors.h[0];
    ctx.fillRect(w - (history.length - index) * step, h - height, Math.max(1, step - 2), height);
  });
  if (!need) return;
  const y = h - Math.round(need / peak * (h - 6));
  ctx.fillStyle = "#abbacc";
  for (let x = 0; x < w; x += 13) ctx.fillRect(x, y, 6, 2);
}

function cachePercent(s) {
  if (!s?.served || !known(s.served_cached)) return "N/A";
  return Math.round(100 * s.served_cached / s.served) + "%";
}

export function rows(snapshot, state, transfer, outRate) {
  const s = snapshot.stats, connection = s?.session;
  const read = s?.readahead;
  const requested = number(s?.requests) + (s?.duplicates ? " (" + number(s.duplicates) + " repeats)" : "");
  const connectionCount = connection?.dialed
    ? number(connection.connected) + " / " + number(connection.dialed) : number(s?.peers_known) + " known";
  return [
    ["On device", bytes(snapshot.have) + " / " + bytes(snapshot.size)],
    ["Player buffer", secs(state.buffer)],
    ["Download", rate(s?.rate_in)], ["Playback needs", rate(state.need)],
    ["Node ahead (est.)", secs(state.lead)], ["To player", rate(outRate)],
    ["In flight", number(s?.inflight)], ["From node cache", cachePercent(s)],
    ["Node requests", requested], ["Failed chunks", number(s?.batch_failures)],
    ["Peer coverage at read", coverage(snapshot)],
    ["Connected / dialed", connectionCount], ["Read ahead", read ? bytes(read.end - read.start) : "Idle"],
    ["Sent to player", bytes(transfer.delivered)], ["Preview requests", number(transfer.reads)],
    ["Node session", secs(s?.elapsed)], ["Preview open", secs((performance.now() - transfer.started) / 1000)]
  ];
}

// A legacy Lockr peer advertises the active 1 MiB object, not the movie.
// Unknown reports never become empty strips or zero-percent claims.
function inventory(data, {size, index, chunkSize}) {
  const scope = chunkSize ? "chunk " + (index + 1) : "file";
  if (!data || data.size !== (chunkSize ?? size) || !Number.isSafeInteger(data.have) ||
      data.have < 0 || data.have > data.size || !Number.isSafeInteger(data.age) || data.age < 0 || data.age >= 90 ||
      typeof data.map !== "string" || !/^[hp.]{1,100}$/.test(data.map)) {
    return {summary: "Availability unknown"};
  }
  const tenths = Math.floor(1000 * data.have / data.size);
  const percent = data.have && !tenths ? "<0.1" : tenths / 10;
  const age = data.age === 0 ? "just now" : data.age + " s ago";
  const summary = percent + "% of " + scope + " · " + age;
  return {summary, map: data.map, amount: bytes(data.have) + " / " + bytes(data.size)};
}

// Never copy endpoint strings, addresses, URLs, auth identifiers or node
// error text into an embedded page's report or clipboard.
export function peerRows(snapshot) {
  const {stats} = snapshot;
  if (!Array.isArray(stats?.peers)) return [];
  const peers = stats.peers.filter(p => p && typeof p === "object" && !Array.isArray(p));
  peers.sort((a, b) => (known(b.rate) ? b.rate : 0) - (known(a.rate) ? a.rate : 0));
  return peers.map((p, i) => {
    const protocol = ["tcp", "quic", "tor", "i2p", "utp"].includes(p.transport) ? " " + p.transport.toUpperCase() : "";
    const {summary, map, amount} = inventory(p.availability, snapshot);
    const label = "Peer " + (i + 1) + protocol + " · " + summary;
    const values = [rate(p.rate), bytes(p.bytes)];
    if (known(p.last_ms)) values.push(number(p.last_ms) + " ms/chunk");
    if (known(p.requests)) values.push(number(p.requests) + " requests");
    if (p.inflight) values.push(number(p.inflight) + " in flight");
    if (p.failed) values.push(number(p.failed) + " failed");
    return {label, map, amount, details: values.join(" · ")};
  });
}
