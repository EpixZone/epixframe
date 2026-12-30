import { openPdf } from "./pdf.js";
import { attach } from "./choices.js";
import { switchTransfer } from "./playback.js";

// Install only for isolated Xite origins and only on a requested preview.
const script = globalThis.location?.href && new URL("./lockr-worker.js", location.href);
const channel = "epix-files/preview/1";
const local = /^(?:epix-(epix1[a-z0-9]{38})|(epix1[a-z0-9]{58}))\.localhost$/.exec(globalThis.location?.hostname || "");
const isolated = validAddress => (local && validAddress(local[1] || local[2])) ||
  /^[a-z0-9-]+\.content\.epix$/.test(globalThis.location?.hostname || "");

async function controlPage() {
  const workers = navigator.serviceWorker;
  await workers.register(script, { updateViaCache: "none" });
  if (workers.controller?.scriptURL === script.href) return;
  await new Promise((resolve, reject) => {
    function finish() {
      clearTimeout(timer);
      workers.removeEventListener("controllerchange", finish);
      if (workers.controller?.scriptURL === script.href) resolve();
      else reject(new Error("Could not start streaming. Reopen this page and try again."));
    }
    const timer = setTimeout(finish, 10000);
    workers.addEventListener("controllerchange", finish);
  });
}

export async function controlDownload(validAddress) {
  if (!isolated(validAddress) || !isSecureContext || self.origin !== location.origin || !navigator.serviceWorker) {
    throw new Error("For this large download, use an isolated EpixNet tab.");
  }
  await controlPage();
}

function bufferedAhead(player) {
  if (!(player instanceof HTMLMediaElement) || player.seeking || player.readyState < 3) return 0;
  const { buffered, currentTime } = player;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime < buffered.end(i)) {
      return buffered.end(i) - currentTime;
    }
  }
  return 0;
}

// Leave room for an initial seek or a video index. Further reads wait
// for playback when the player has more than twenty seconds buffered.
async function waitForPlayback(player, port, closed) {
  let nextPing = performance.now() + 15000;
  while (!closed() && bufferedAhead(player) > 20) {
    await new Promise(resolve => setTimeout(resolve, 250));
    if (!closed() && performance.now() >= nextPing) {
      port.postMessage("buffered");
      nextPing = performance.now() + 15000;
    }
  }
}

async function answer(event, reader, player, token, fail) {
  if (event.data?.channel !== channel || event.origin !== location.origin ||
      event.source !== navigator.serviceWorker.controller || event.source?.scriptURL !== script.href) return;
  const port = event.ports[0];
  if (!port || event.data.token !== token) return;
  let cancelled = false;
  const closed = () => cancelled || reader.signal.aborted;
  port.onmessage = () => { cancelled = true; };
  try {
    if (closed()) return port.postMessage(null);
    const range = event.data.range;
    if (!range) return port.postMessage({ size: reader.size, type: reader.type });
    if (!range.first) await waitForPlayback(player, port, closed);
    if (closed()) return port.postMessage(null);
    const bytes = await reader.read(range.start, range.end);
    if (closed()) return port.postMessage(null);
    port.postMessage(bytes, [bytes.buffer]);
  } catch (error) {
    port.postMessage(null);
    if (!closed()) fail(error);
  } finally {
    port.close();
  }
}

// Small files also work in opaque frames without a service worker.
async function localUrl(reader) {
  const MiB = 1024 * 1024;
  if (reader.size > 16 * MiB) throw new Error("For this large preview, use an isolated EpixNet tab.");
  const parts = [];
  for (let offset = 0; offset < reader.size; offset += MiB) {
    parts.push(await reader.read(offset, Math.min(offset + MiB, reader.size)));
  }
  reader.signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob(parts, { type: reader.type }));
  reader.signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return url;
}

async function source(reader, player, fail, validAddress) {
  if (!isolated(validAddress) || !isSecureContext || self.origin !== location.origin || !navigator.serviceWorker) {
    return localUrl(reader);
  }
  try {
    await controlPage();
  } catch {
    // A browser policy may disable registration even on an isolated host.
    return localUrl(reader);
  }
  reader.signal.throwIfAborted();
  const token = crypto.randomUUID().replaceAll("-", "");
  const respond = event => answer(event, reader, player, token, fail);
  navigator.serviceWorker.addEventListener("message", respond, { signal: reader.signal });
  return new URL(".epix-preview/" + token, location.href).href;
}

function playback(reader, player, container, validAddress, onError) {
  const options = document.createElement("span");
  options.className = "ep-track-options";
  const notice = document.createElement("span");
  notice.className = "ep-track-notice";
  notice.setAttribute("role", "status");
  if (reader.playback) {
    const shell = container.querySelector(".epix-playback");
    shell.append(options, notice);
  }
  const sources = reader.playback?.sources.map(choice => ({
    label: choice.label,
    async open(signal, fail) {
      if (!player.canPlayType(choice.type)) throw new Error("Unsupported codec");
      let transfer;
      const file = await choice.open(signal, (_, monitor) => { transfer = monitor; });
      const src = await source(file, player, fail, validAddress);
      return {src, transfer};
    }
  }));
  return attach({
    player, container: options, signal: reader.signal, captions: reader.playback?.captions, sources,
    onSource: file => switchTransfer(player, file.transfer),
    onStatus: text => { notice.textContent = text; },
    onError
  });
}

export async function showFile(reader, container, status, fail, {pdfViewer, validAddress, frame, media}) {
  if (reader.type === "application/pdf") {
    return openPdf(container, reader, status, fail, pdfViewer, frame);
  }
  const image = reader.type.startsWith("image/");
  const player = media || document.createElement("img");
  player.className = "lockr-media";
  if (image) {
    player.onerror = () => fail(new Error("Cannot preview this file. Check the format or try again."));
    player.alt = reader.name;
    player.onload = () => { status.textContent = ""; };
  } else {
    player.setAttribute("aria-label", reader.name);
    player.onwaiting = () => { status.textContent = "Buffering…"; };
    player.onplaying = player.onloadedmetadata = () => { status.textContent = ""; };
  }
  if (image) container.replaceChildren(player);
  reader.signal.addEventListener("abort", () => {
    player.onerror = null;
    player.removeAttribute("src");
    if (!image) player.load();
  }, { once: true });
  let session;
  const report = error => (session?.fail ?? fail)(error);
  const url = await source(reader, player, report, validAddress);
  reader.signal.throwIfAborted();
  player.src = url;
  if (!image) session = playback(reader, player, container, validAddress, fail);
}
