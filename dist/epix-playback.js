(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
  typeof define === 'function' && define.amd ? define(['exports'], factory) :
  (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.EpixPlayback = {}));
})(this, (function (exports) { 'use strict';

  // This module also ships on its own so a source Xite can keep its native
  // signed or decrypted range reader. URLs come from that reader, never from
  // the publisher's catalog. No secondary stream opens until a user chooses it.
  const MiB = 1024 * 1024;
  const timestamp = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;

  function milliseconds(time) {
    const parts = timestamp.exec(time);
    if (!parts) return NaN;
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
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MiB) return false;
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

  exports.attach = attach;
  exports.diagnosis = diagnosis;
  exports.validateVtt = validateVtt;

}));
