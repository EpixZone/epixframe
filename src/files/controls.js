// Controls bind to the same media element that owns the verified stream.
// Both arrows wrap the same centered digits. Leave the top arc clear
// for the arrowhead, including its stroke and rounded ends.
const ten = "M8 12L9.75 10.75V16.75 M12.5 12.5a1.75 1.75 0 0 1 3.5 0V15a1.75 1.75 0 0 1-3.5 0Z";
const icons = {
  back: "M13.5 1.5L10 4.5 13.5 7.5 M10 4.5H12A9 9 0 1 1 4.21 9 " + ten,
  forward: "M10.5 1.5L14 4.5 10.5 7.5 M14 4.5H12A9 9 0 1 0 19.79 9 " + ten,
  sound: "M3 9H7L12 5V19L7 15H3ZM16 9Q19 12 16 15M19 5Q26 12 19 19",
  muted: "M3 9H7L12 5V19L7 15H3ZM16 10 21 15M21 10 16 15",
  full: "M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15",
  exit: "M9 4V9H4M20 9H15V4M15 20V15H20M4 15H9V20"
};

function part(tag, name, ...children) {
  const node = document.createElement(tag);
  node.className = "ep-" + name;
  node.append(...children);
  return node;
}

const svgNamespace = "http://www.w3.org/2000/svg";

function shape(d, fill) {
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", fill);
  return path;
}

// Epix's four facets frame a high-contrast transport symbol. Keep them
// inside the control so playback never needs an external image request.
function playbackMark(svg, playing) {
  svg.setAttribute("viewBox", "0 0 72 72");
  svg.classList.add("ep-mark");
  const symbol = playing
    ? "M25 25Q25 23 27 23H31Q33 23 33 25V47Q33 49 31 49H27Q25 49 25 47ZM39 25Q39 23 41 23H45Q47 23 47 25V47Q47 49 45 49H41Q39 49 39 47Z"
    : "M26 24Q26 20.5 29.5 22.5L50 34Q53.5 36 50 38L29.5 49.5Q26 51.5 26 48Z";
  svg.append(
    shape("M16.5 16.5H55.5V55.5H16.5Z", "#060c16"),
    shape("M17 17L31 3Q36 -2 41 3L55 17Z", "#726bef"),
    shape("M55 17L69 31Q74 36 69 41L55 55Z", "#a463ed"),
    shape("M55 55L41 69Q36 74 31 69L17 55Z", "#69e9f5"),
    shape("M17 55L3 41Q-2 36 3 31L17 17Z", "#31bdc6"),
    shape(symbol, "#fff")
  );
}

function setIcon(button, name, label) {
  if (button.title === label) return;
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("aria-hidden", "true");
  if (name === "play" || name === "pause") {
    playbackMark(svg, name === "pause");
  } else {
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = shape(icons[name], "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", name === "back" || name === "forward" ? "1.55" : "1.9");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
  }
  button.title = label;
  button.setAttribute("aria-label", label);
  button.replaceChildren(svg);
}

function button(name, icon, label, action, signal) {
  const node = part("button", name);
  node.type = "button";
  setIcon(node, icon, label);
  node.addEventListener("click", action, {signal});
  return node;
}

function range(name, label) {
  const input = part("input", name);
  input.type = "range";
  input.min = input.value = "0";
  input.max = "1";
  input.step = "any";
  input.setAttribute("aria-label", label);
  return input;
}

function clock(seconds) {
  const total = Math.floor(seconds);
  const pad = value => String(value).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  const prefix = minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes;
  return prefix + ":" + pad(total % 60);
}

// A paused Chromium player with metadata alone can read a WebM from the
// beginning on its first seek. Let it request the cue index first. A
// fully cached clip may never send another progress event.
export function seekController(player, signal) {
  let target, timer;
  function stop() {
    clearTimeout(timer);
    player.removeEventListener("progress", commit);
    player.removeEventListener("emptied", stop);
    signal.removeEventListener("abort", stop);
    target = undefined;
  }
  function commit() {
    const time = target;
    stop();
    if (!signal.aborted && Number.isFinite(player.duration)) player.currentTime = time;
  }
  function move(time) {
    if (signal.aborted || !Number.isFinite(player.duration)) return;
    const waiting = target !== undefined;
    target = Math.max(0, Math.min(player.duration, time));
    if (waiting) return;
    if (player.tagName !== "VIDEO" || !player.paused || player.played.length ||
        player.preload !== "metadata" || target === 0) return commit();
    signal.addEventListener("abort", stop, {once: true});
    player.addEventListener("progress", commit, {once: true});
    player.addEventListener("emptied", stop, {once: true});
    timer = setTimeout(commit, 750);
    player.preload = "auto";
  }
  return { move, time: () => target ?? player.currentTime };
}

function timeline(player, position, signal) {
  const seek = range("seek", "Seek");
  const time = part("span", "time");
  let scrubbing = false;
  function paint() {
    const duration = Number.isFinite(player.duration) ? player.duration : 0;
    seek.disabled = duration <= 0;
    seek.max = String(duration || 1);
    if (!scrubbing) seek.value = String(position.time());
    const value = seek.valueAsNumber;
    time.textContent = clock(value) + " / " + (duration ? clock(duration) : "–:––");
    seek.setAttribute("aria-valuetext", time.textContent);
    seek.style.setProperty("--ep-fill", 100 * value / (duration || 1) + "%");
    // A distant seek can leave gaps between buffered ranges.
    const fills = [];
    const ranges = duration ? player.buffered.length : 0;
    for (let i = 0; i < ranges; i++) {
      const start = 100 * player.buffered.start(i) / duration;
      const end = 100 * player.buffered.end(i) / duration;
      fills.push("linear-gradient(90deg, transparent " + start + "%, #899dad " + start +
        "% " + end + "%, transparent " + end + "%)");
    }
    seek.style.setProperty("--ep-buffer", fills.join(",") || "none");
  }

  // Preview the drag locally. Only committing the thumb requests a new range.
  seek.addEventListener("input", () => { scrubbing = true; paint(); }, {signal});
  seek.addEventListener("change", () => {
    scrubbing = false;
    if (!seek.disabled) position.move(seek.valueAsNumber);
    paint();
  }, {signal});
  seek.addEventListener("pointercancel", () => { scrubbing = false; paint(); }, {signal});
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "progress", "seeked"]) {
    player.addEventListener(event, paint, {signal});
  }
  paint();
  return {seek, time};
}

function soundControls(player, signal) {
  const volume = range("volume", "Volume");
  const mute = button("mute", "sound", "Mute", () => {
    if (player.volume === 0) {
      player.volume = 0.5;
      player.muted = false;
    } else player.muted = !player.muted;
  }, signal);
  function update() {
    const silent = player.muted || player.volume === 0;
    setIcon(mute, silent ? "muted" : "sound", silent ? "Unmute" : "Mute");
    volume.value = String(player.muted ? 0 : player.volume);
    const percent = Math.round(volume.valueAsNumber * 100) + "%";
    volume.setAttribute("aria-valuetext", percent);
    volume.style.setProperty("--ep-fill", percent);
  }
  volume.addEventListener("input", () => {
    player.volume = volume.valueAsNumber;
    player.muted = false;
    update();
  }, {signal});
  player.addEventListener("volumechange", update, {signal});
  update();
  return [mute, volume];
}

function speedControl(player, signal) {
  const speed = part("select", "speed");
  speed.setAttribute("aria-label", "Playback speed");
  speed.title = "Playback speed";
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const option = document.createElement("option");
    option.value = String(rate);
    option.textContent = rate + "×";
    speed.append(option);
  }
  speed.value = String(player.playbackRate);
  speed.addEventListener("change", () => { player.playbackRate = Number(speed.value); }, {signal});
  player.addEventListener("ratechange", () => { speed.value = String(player.playbackRate); }, {signal});
  return speed;
}

function fullscreenControl(shell, signal) {
  const full = button("fullscreen", "full", "Full screen", async () => {
    try {
      if (document.fullscreenElement === shell) await document.exitFullscreen();
      else await shell.requestFullscreen();
    } catch {
      // A host may prohibit fullscreen even when the API is present.
      full.hidden = true;
    }
  }, signal);
  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement === shell;
    setIcon(full, on ? "exit" : "full", on ? "Exit full screen" : "Full screen");
  }, {signal});
  return full;
}

function transport(player, position, badge, toggle, signal) {
  const play = button("play", "play", "Play", toggle, signal);
  const back = button("back", "back", "Back 10 seconds", () => {
    position.move(position.time() - 10);
  }, signal);
  const forward = button("forward", "forward", "Forward 10 seconds", () => {
    position.move(position.time() + 10);
  }, signal);
  function update() {
    const paused = player.paused || player.ended;
    setIcon(play, paused ? "play" : "pause", paused ? "Play" : "Pause");
    if (badge) badge.hidden = !paused;
    back.disabled = forward.disabled = !Number.isFinite(player.duration) || player.duration <= 0;
  }
  for (const event of ["play", "pause", "ended", "durationchange", "loadedmetadata"]) {
    player.addEventListener(event, update, {signal});
  }
  update();
  return part("span", "transport", back, play, forward);
}

// Adapted from DeFlix's EpixPlayer. Scope shortcuts to this toolbar so
// they cannot intercept typing or control a second player in the feed.
function shortcuts(controls, player, toggle, signal) {
  controls.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey ||
        event.target.matches("select, .ep-volume")) return;
    switch (event.key) {
      case "k": toggle(); break;
      case "ArrowLeft": case "j": controls.querySelector(".ep-back").click(); break;
      case "ArrowRight": case "l": controls.querySelector(".ep-forward").click(); break;
      case "ArrowUp": player.volume = Math.min(1, player.volume + 0.1); break;
      case "ArrowDown": player.volume = Math.max(0, player.volume - 0.1); break;
      case "m": controls.querySelector(".ep-mute").click(); break;
      case "f": controls.querySelector(".ep-fullscreen")?.click(); break;
      default: return;
    }
    event.preventDefault();
  }, {signal});
}

export function addControls(shell, player, signal) {
  const stage = shell.querySelector(".ep-stage");
  if (!stage || signal.aborted) return;
  const controller = new AbortController();
  const events = controller.signal;
  const controls = part("span", "controls");
  let badge;
  function fallback() {
    controller.abort();
    const pill = controls.querySelector(".ep-transfer-toggle");
    if (pill) controls.after(pill);
    controls.remove();
    badge?.remove();
    player.controls = true;
  }
  function toggle() {
    if (player.paused) player.play().catch(error => {
      if (error.name !== "AbortError" && !events.aborted) fallback();
    });
    else player.pause();
  }
  try {
    const position = seekController(player, events);
    const {seek, time} = timeline(player, position, events);
    const tools = part("span", "tools", ...soundControls(player, events), speedControl(player, events));
    if (player.tagName === "VIDEO") {
      badge = button("badge", "play", "Play video", toggle, events);
      player.addEventListener("click", toggle, {signal: events});
      if (document.fullscreenEnabled && shell.requestFullscreen) tools.append(fullscreenControl(shell, events));
      stage.append(badge);
    }
    const keys = transport(player, position, badge, toggle, events);
    controls.append(seek, part("span", "toolbar", keys, time, tools));
    shortcuts(controls, player, toggle, events);
    shell.append(controls);
    signal.addEventListener("abort", () => controller.abort(), {once: true});
    player.controls = false;
  } catch {
    fallback();
  }
}
