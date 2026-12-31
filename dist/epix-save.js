(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
  typeof define === 'function' && define.amd ? define(['exports'], factory) :
  (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.EpixSave = {}));
})(this, (function (exports) { 'use strict';

  // Only an explicit download can start this handshake. The page keeps the
  // reader (and any decryption keys) and hands over one range at a time.
  const step = 1024 * 1024;
  const channel = "epix-files/save/1";

  async function readPart(reader, start) {
    reader.signal.throwIfAborted();
    const end = Math.min(start + step, reader.size);
    const bytes = await reader.read(start, end);
    reader.signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || bytes.length !== end - start) {
      throw new Error("Incomplete download range.");
    }
    // Never detach a cached buffer, or disclose bytes beyond the requested view.
    return bytes.slice();
  }

  async function copyTo(reader, write, progress) {
    for (let start = 0; start < reader.size; start += step) {
      const bytes = await readPart(reader, start);
      await write(bytes);
      reader.signal.throwIfAborted();
      progress(start + bytes.length, reader.size);
    }
  }

  async function saveSmall(reader, name, progress) {
    const parts = [];
    await reader.materialize?.();
    await copyTo(reader, bytes => parts.push(bytes), progress);
    reader.signal.throwIfAborted();
    const link = document.createElement("a");
    link.download = name;
    const url = URL.createObjectURL(new Blob(parts, {type: "application/octet-stream"}));
    link.href = url;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  }

  async function saveToDisk(reader, name, progress) {
    const file = await globalThis.showSaveFilePicker({suggestedName: name});
    reader.signal.throwIfAborted();
    const writer = await file.createWritable();
    try {
      await copyTo(reader, bytes => writer.write(bytes), progress);
      reader.signal.throwIfAborted();
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
  }

  function streamToBrowser(reader, name, progress) {
    const token = crypto.randomUUID().replaceAll("-", "");
    const frame = document.createElement("iframe");
    frame.hidden = true;
    const {port1: port, port2} = new MessageChannel();
    const {size, signal} = reader;
    const controller = navigator.serviceWorker.controller;
    return new Promise((resolve, reject) => {
      let cursor = 0, reading = false, closed = false;
      let timer = setTimeout(expired, 15000);
      function finish(error) {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (error) port.postMessage("cancel");
        port.close();
        frame.remove();
        if (error) reject(error);
        else resolve();
      }
      function expired() {
        finish(new Error("Download timed out. Reopen the Xite and try again."));
      }
      function abort() {
        finish(signal.reason);
      }
      signal.addEventListener("abort", abort, {once: true});
      port.onmessageerror = expired;
      port.onmessage = async ({data}) => {
        if (closed) return;
        clearTimeout(timer);
        timer = setTimeout(expired, 135000);
        try {
          if (data === "ready" && !frame.src) {
            frame.src = new URL(".epix-save/" + token, location.href).href;
            document.body.append(frame);
            return;
          }
          if (data === "done" && cursor === size) return finish();
          if (reading || data !== cursor || cursor >= size) throw new Error("Download interrupted.");
          reading = true;
          const bytes = await readPart(reader, cursor);
          if (closed) return;
          cursor += bytes.length;
          progress(cursor, size);
          if (!closed) port.postMessage(bytes, [bytes.buffer]);
          reading = false;
        } catch (error) {
          finish(error);
        }
      };
      try {
        controller.postMessage({channel, token, name, size}, [port2]);
      } catch (error) {
        finish(error);
      }
    });
  }

  function downloadName(name) {
    const safe = name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}]/gu, "_").trim();
    let start = 0, end = safe.length;
    while (start < end && (safe[start] === "." || safe[start] === " ")) start++;
    while (end > start && (safe[end - 1] === "." || safe[end - 1] === " ")) end--;
    return safe.slice(start, end) || "download";
  }

  // controlPage must install the signed worker only on this Xite's isolated
  // origin. The browser file picker is available in some top-level clients.
  async function saveFile({reader, name, controlPage, progress = () => {}}) {
    reader.signal.throwIfAborted();
    if (!Number.isSafeInteger(reader.size) || reader.size <= 0) throw new Error("Invalid file size.");
    const filename = downloadName(name);
    if (reader.size <= 16 * step) return saveSmall(reader, filename, progress);
    if (typeof window !== "undefined" && window.top === window.self &&
        typeof globalThis.showSaveFilePicker === "function" &&
        globalThis.navigator?.userActivation?.isActive) {
      return saveToDisk(reader, filename, progress);
    }
    await controlPage();
    reader.signal.throwIfAborted();
    return streamToBrowser(reader, filename, progress);
  }

  exports.saveFile = saveFile;

}));
