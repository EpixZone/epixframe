/*! Playback adapted from DeFlix EpixPlayer.
MIT License

Copyright (c) 2025 EpixNet Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
  typeof define === 'function' && define.amd ? define(['exports'], factory) :
  (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.EpixPlayback = {}));
})(this, (function (exports) { 'use strict';

  // This module also ships on its own so a source Xite can keep its native
  // signed or decrypted range reader. URLs come from that reader, never from
  // the publisher's catalog. No secondary stream opens until a user chooses it.
  const MiB$1 = 1024 * 1024;
  const timestamp = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;

  function milliseconds(time) {
    const parts = timestamp.exec(time);
    if (!parts) return Number.NaN;
    return (((Number(parts[1] || 0) * 60 + Number(parts[2])) * 60 + Number(parts[3])) * 1000 + Number(parts[4]));
  }

  function isCue(block) {
    const lines = block.split("\n", 4);
    if (/^NOTE(?:[ \t]|$)/.test(lines[0])) return false;
    const index = lines[0].includes("-->") ? 0 : 1;
    if (!lines[index + 1]) return false;
    const [from, arrow, to] = lines[index].split(/[ \t]+/, 3);
    const end = milliseconds(to);
    return arrow === "-->" && Number.isSafeInteger(end) && end > milliseconds(from);
  }

  // Hand parsing and display to the browser's text-track implementation.
  // Accept only bounded UTF-8, with a real cue and no stylesheet blocks.
  function validateVtt(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MiB$1) return false;
    try {
      const text = new TextDecoder("utf-8", {fatal: true}).decode(bytes).replaceAll(/\r\n?/g, "\n");
      if (text.includes("\0") || /^STYLE[ \t]*$/m.test(text)) return false;
      const [header, ...blocks] = text.split(/\n{2,}/);
      return /^WEBVTT(?:[ \t\n]|$)/.test(header) &&
        !header.includes("-->") && blocks.some(isCue);
    } catch {
      return false;
    }
  }

  // Never put a node's raw error, file path or peer address in the page.
  function diagnosis(error) {
    const reason = String(error?.message || error?.error || error || "").slice(0, 512);
    if (/permission|denied|forbidden|grant|unauthori[sz]ed/i.test(reason)) {
      return "Access was not granted. Allow the source Xite and try again.";
    }
    if (/digest|changed|hash|signature|integrity|signed|verification/i.test(reason)) {
      return "The signed file changed or could not be verified. Reopen the preview.";
    }
    if (error?.code === 2 || /range|chunk|peer|network|unavailable|timed? ?out|not arrived|incomplete|not fully/i.test(reason)) {
      return "A media range is unavailable. Check the peer coverage and retry, or choose a different quality.";
    }
    if ([3, 4].includes(error?.code) || error?.name === "NotSupportedError" || /codec|decode|format/i.test(reason)) {
      return "This browser cannot decode the media. Try another format or video quality.";
    }
    return "Could not play this file. Check the source and try again.";
  }

  function control(container, name, title, first, options) {
    const select = document.createElement("select");
    select.className = "ep-" + name;
    select.setAttribute("aria-label", title);
    select.title = title;
    for (const [i, label] of [first, ...options.map(option => option.label)].entries()) {
      const item = document.createElement("option");
      item.value = String(i);
      item.textContent = label;
      select.append(item);
    }
    const label = document.createElement("label");
    label.className = "ep-picker";
    label.append(title, select);
    container.append(label);
    return select;
  }

  function subtitles({player, container, captions, onStatus, signal}) {
    const select = control(container, "subtitles", "Subtitles", "Off", captions);
    let pending;
    const clear = () => pending?.abort();
    signal.addEventListener("abort", clear, {once: true});
    select.addEventListener("change", async () => {
      clear();
      const choice = captions[Number(select.value) - 1];
      if (!choice) return onStatus("");
      pending = new AbortController();
      const job = pending.signal;
      function failed() {
        if (job.aborted) return;
        clear();
        select.value = "0";
        onStatus("Subtitles unavailable. Choose a different track or try again.");
      }
      onStatus("Loading subtitles…");
      try {
        const bytes = await choice.read(job);
        if (job.aborted) return;
        if (!validateVtt(bytes)) return failed();
        const track = document.createElement("track");
        const url = URL.createObjectURL(new Blob([bytes], {type: "text/vtt"}));
        job.addEventListener("abort", () => {
          track.remove();
          URL.revokeObjectURL(url);
        }, {once: true});
        track.kind = "subtitles";
        track.label = choice.label;
        track.srclang = choice.lang;
        track.addEventListener("error", failed, {signal: job});
        track.addEventListener("load", () => {
          if (!track.track.cues?.length) failed();
          else onStatus("");
        }, {signal: job});
        track.src = url;
        player.append(track);
        track.track.mode = "showing";
        player.addEventListener("loadedmetadata", () => { track.track.mode = "showing"; }, {signal: job});
      } catch {
        failed();
      }
    }, {signal});
  }

  function position(player) {
    return {
      time: Number.isFinite(player.currentTime) ? player.currentTime : 0,
      play: !player.paused && !player.ended,
      rate: player.playbackRate
    };
  }

  function quality({player, container, sources, onStatus, onError, signal, onSource}) {
    const select = control(container, "quality", "Video quality", "Original", sources);
    const original = {index: 0, file: {src: player.src}};
    let active = original;
    let pending, resume, last;
    function remember() {
      if (!resume && !player.error) last = position(player);
    }
    for (const event of ["play", "pause", "timeupdate", "ratechange"]) {
      player.addEventListener(event, remember, {signal});
    }

    function cancel(job) {
      if (!job || job === original) return;
      clearTimeout(job.timer);
      job.controller.abort();
      job.file?.close?.();
    }

    function activate(job, notice = "") {
      const previous = active;
      resume ??= player.error && last ? last : position(player);
      active = job;
      pending = null;
      select.value = String(job.index);
      clearTimeout(job.timer);
      if (active !== original) job.timer = setTimeout(() => recover(job, "Timed out"), 30000);
      player.src = job.file.src;
      onSource?.(job.file);
      cancel(previous);
      onStatus(notice);
    }

    function recover(job, error) {
      if (signal.aborted) return;
      const message = diagnosis(error);
      if (job === pending) {
        pending = null;
        cancel(job);
        select.value = String(active.index);
        onStatus(message);
      } else if (job === active) {
        if (active === original) return onError(new Error(message));
        cancel(pending);
        activate(original, message + " Returning to the original.");
      }
    }

    async function change() {
      const index = Number(select.value);
      cancel(pending);
      pending = null;
      if (index === active.index) return onStatus("");
      if (index === 0) return activate(original);
      const job = pending = {controller: new AbortController(), index};
      const fail = error => recover(job, error);
      onStatus("Checking video quality…");
      job.timer = setTimeout(() => fail("Timed out"), 30000);
      try {
        job.file = await sources[index - 1].open(job.controller.signal, fail);
        if (job.controller.signal.aborted) return job.file?.close?.();
        if (!job.file?.src) return fail("Source unavailable");
        activate(job);
      } catch (error) {
        fail(error);
      }
    }

    function restore() {
      if (!resume) return;
      const {time, rate, play} = resume;
      if (active !== original && (!Number.isFinite(player.duration) || time > player.duration)) {
        return recover(active, "Source unavailable");
      }
      player.playbackRate = rate;
      if (time && Number.isFinite(player.duration)) player.currentTime = Math.min(player.duration, time);
      if (!play) clearTimeout(active.timer);
      if (play) player.play().catch(error => {
        if (!signal.aborted && error.name === "NotAllowedError") onStatus("Press play to resume.");
      });
      resume = null;
    }
    select.addEventListener("change", change, {signal});
    player.addEventListener("loadedmetadata", restore, {signal});
    player.addEventListener("loadeddata", () => clearTimeout(active.timer), {signal});
    player.onerror = () => recover(active, player.error);
    signal.addEventListener("abort", () => {
      cancel(pending);
      cancel(active);
      player.onerror = null;
    }, {once: true});
    return {fail: error => recover(original, error)};
  }

  function attach(options) {
    const {player, signal, captions, sources, onError} = options;
    signal.throwIfAborted();
    if (captions?.length) subtitles(options);
    if (sources?.length) return quality(options);
    const fail = error => { if (!signal.aborted) onError(new Error(diagnosis(error))); };
    player.onerror = () => fail(player.error);
    signal.addEventListener("abort", () => { player.onerror = null; }, {once: true});
    return {fail};
  }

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

  function part$1(tag, name, ...children) {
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
    const node = part$1("button", name);
    node.type = "button";
    setIcon(node, icon, label);
    node.addEventListener("click", action, {signal});
    return node;
  }

  function range(name, label) {
    const input = part$1("input", name);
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
  function seekController(player, signal) {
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
    const time = part$1("span", "time");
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
    const speed = part$1("select", "speed");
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
    return part$1("span", "transport", back, play, forward);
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

  function addControls(shell, player, signal) {
    const stage = shell.querySelector(".ep-stage");
    if (!stage || signal.aborted) return;
    const controller = new AbortController();
    const events = controller.signal;
    const controls = part$1("span", "controls");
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
      const tools = part$1("span", "tools", ...soundControls(player, events), speedControl(player, events));
      if (player.tagName === "VIDEO") {
        badge = button("badge", "play", "Play video", toggle, events);
        player.addEventListener("click", toggle, {signal: events});
        if (document.fullscreenEnabled && shell.requestFullscreen) tools.append(fullscreenControl(shell, events));
        stage.append(badge);
      }
      const keys = transport(player, position, badge, toggle, events);
      controls.append(seek, part$1("span", "toolbar", keys, time, tools));
      shortcuts(controls, player, toggle, events);
      shell.append(controls);
      signal.addEventListener("abort", () => controller.abort(), {once: true});
      player.controls = false;
    } catch {
      fallback();
    }
  }

  // Transfer display adapted from the DeFlix EpixPlayer. The node knows what
  // is stored, while the browser alone knows which times it can play now.
  const colors = {
    h: ["#43d4c6", "Downloaded"], p: ["#258784", "Partial"],
    d: ["#ffc25a", "Downloading"], q: ["#a396ff", "Queued"], ".": ["#435366", "Not yet"]
  };
  const known = n => Number.isFinite(n) && n >= 0;
  const number = n => known(n) ? String(n) : "N/A";
  function bytes(n) {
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
  function coverage(snapshot) {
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

  function health(snapshot, player) {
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
  function drawChunks(strip, map, position) {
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

  function legend(container) {
    for (const [color, name] of Object.values(colors)) {
      const label = document.createElement("span");
      const dot = document.createElement("i");
      dot.style.backgroundColor = color;
      label.append(dot, name);
      container.append(label);
    }
  }

  function drawSpark(canvas, history, need) {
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

  function rows(snapshot, state, transfer, outRate) {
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
  function peerRows(snapshot) {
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

  // Legacy Lockr files have one path per 1 MiB object. Named public files
  // have one path with a finer-grained EDX chunk map.
  const MiB = 1024 * 1024;
  const validMap = /^[hpdq.]{1,300}$/;

  function playbackOffset(player, size) {
    const fraction = player.currentTime / player.duration;
    return Number.isFinite(fraction) ? Math.max(0, Math.min(size - 1, Math.floor(size * fraction))) : 0;
  }

  function reportedMap(stats) {
    const map = stats?.chunks?.map;
    return typeof map === "string" && validMap.test(map) ? map : "";
  }

  class MediaTransfer {
    delivered = 0;
    reads = 0;

    constructor({size, path, objects, objectOverhead = 0, request, signal}) {
      this.size = size;
      this.path = path;
      this.objects = objects;
      this.objectOverhead = objectOverhead;
      this.request = request;
      this.signal = signal;
      this.pending = new Map();
      this.held = objects || ["."];
      this.started = performance.now();
      this.changed = () => {};
    }

    // The reader serializes actual object reads. Track pending ranges as soon
    // as they arrive, including a range that straddles an object boundary.
    queue(start, end) {
      if (!this.objects) return;
      for (let i = Math.floor(start / MiB); i * MiB < end; i++) {
        this.pending.set(i, (this.pending.get(i) || 0) + 1);
      }
      this.changed();
    }

    begin(index, offset) {
      this.loading = index;
      this.requested = offset;
      this.changed();
    }

    verified(index) {
      this.held[index] = "h";
      this.loading = undefined;
      this.changed();
    }

    served(start, end) {
      this.delivered += end - start;
      this.reads++;
      if (!this.objects) this.loading = undefined;
      if (this.objects) {
        for (let i = Math.floor(start / MiB); i * MiB < end; i++) {
          const left = this.pending.get(i) - 1;
          if (left > 0) this.pending.set(i, left);
          else this.pending.delete(i);
        }
      }
      this.changed();
    }

    get complete() {
      return this.held.every(value => value === "h");
    }

    target(offset) {
      if (!this.objects) {
        const cursor = this.loading === undefined ? offset : this.requested ?? offset;
        return {index: 0, path: this.path, offset: cursor};
      }
      const index = this.loading ?? Math.floor(offset / MiB);
      const length = Math.min(MiB, this.size - index * MiB);
      return {index, path: this.path + index + ".bin", offset: Math.max(0, Math.min(length - 1, offset - index * MiB))};
    }

    // Query only the active path. Stats are optional, untrusted diagnostics.
    // A response for a previous seek cannot replace the current object's data.
    async sample(offset) {
      if (this.signal.aborted || this.sampling) return;
      const target = this.target(offset());
      this.sampling = true;
      try {
        const result = await this.request("fileTransferStats", {inner_path: target.path, offset: target.offset});
        if (!this.signal.aborted && target.index === this.target(offset()).index) {
          this.sampledIndex = target.index;
          this.sampledOffset = target.offset;
          this.stats = result && typeof result === "object" ? result : null;
        }
      } catch {
        this.stats = null;
      } finally {
        this.sampling = false;
      }
    }

    snapshot(offset) {
      const index = this.target(offset).index;
      const stats = this.sampledIndex === index ? this.stats : null;
      const common = {stats, index, size: this.size, complete: this.complete, sampledOffset: this.sampledOffset};
      if (!this.objects) {
        const raw = reportedMap(stats);
        const fallback = this.loading === 0 ? "d" : ".";
        const map = this.complete ? "h".repeat(raw.length || 1) : raw || fallback;
        const have = this.complete ? this.size : Math.min(this.size, Math.max(0, Number(stats?.have) || 0));
        const total = stats?.chunks?.groups;
        const groups = raw && Number.isSafeInteger(total) && total >= map.length ? total : null;
        return {...common, map, have, groups, ahead: this.complete ? this.size - offset : stats?.have_ahead};
      }
      let have = 0;
      let ahead = 0;
      const map = this.held.map((state, i) => {
        if (state === "h") {
          const start = i * MiB;
          const end = Math.min(start + MiB, this.size);
          have += end - start;
          if (start <= offset + ahead && end > offset) ahead = end - offset;
          return state;
        }
        if (i === this.loading) return "d";
        return this.pending.has(i) ? "q" : ".";
      }).join("");
      // The node reports a peer's inventory for just the requested object.
      // A sealed object includes its own nonce and authentication tag.
      const chunkSize = Math.min(MiB, this.size - index * MiB) + this.objectOverhead;
      return {...common, map, have, ahead, groups: map.length, chunkSize};
    }
  }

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

  function switchTransfer(player, transfer) {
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

  function mountPlayback(container, type, transfer) {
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

  exports.MediaTransfer = MediaTransfer;
  exports.attach = attach;
  exports.diagnosis = diagnosis;
  exports.mountPlayback = mountPlayback;
  exports.switchTransfer = switchTransfer;
  exports.validateVtt = validateVtt;

}));
