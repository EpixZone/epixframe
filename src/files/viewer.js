import { addSharing } from "./sharing.js";
import { trimLinkPunctuation } from "../link-token.js";
import { openFile } from "./reader.js";
import { mountPlayback } from "./playback.js";
import { showFile } from "./stream.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function reset(view) {
  view.viewer.replaceChildren();
  view.button.setAttribute("aria-expanded", "false");
  view.button.textContent = "Preview file";
  view.title.textContent = view.caption;
  view.status.textContent = "EpixNet may ask for permission to read this " + view.source + ". Only this file will be previewed.";
}

function expand(view) {
  view.button.setAttribute("aria-expanded", "true");
  view.button.textContent = "Close preview";
}

// Every client owns its preview and abort controller. Creating one never
// modifies the page or opens a connection to another Xite.
export function createViewer(files, getFrame, inlineImage, pdfViewer, links) {
  const pending = new WeakMap();
  const active = new Set();
  let visibility, manual, removals;

  // A card may belong to a long feed or a hidden editor. Only visible cards
  // can attempt a local preview, and an explicit click always takes priority.
  function watch(view) {
    if (typeof IntersectionObserver !== "function") return;
    visibility ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const candidate = pending.get(entry.target);
        if (!candidate || !entry.isIntersecting) continue;
        unwatch(candidate);
        if (entry.target.isConnected) void open(candidate, true);
      }
    });
    pending.set(view.panel, view);
    visibility.observe(view.panel);
  }

  function unwatch(view) {
    if (pending.delete(view.panel)) visibility.unobserve(view.panel);
  }

  // The host supplies any inline image policy and its lazy image loader.
  function picture(href, caption, manual) {
    if (manual) {
      const show = element("button", "button button-small lockr-show", "Show image");
      show.type = "button";
      show.addEventListener("click", () => show.replaceWith(picture(href, caption)));
      return show;
    }
    const image = element("img", "lockr-picture lockr-media");
    const name = href.split("/").at(-2);
    image.alt = caption && caption !== href ? caption : "Image for " + name;
    image.width = image.height = 256;
    image.addEventListener("error", () => {
      const retry = element("button", "image-retry", "Image unavailable. Retry");
      retry.type = "button";
      retry.addEventListener("click", () => retry.replaceWith(picture(href, caption)));
      image.replaceWith(retry);
    }, { once: true });
    inlineImage.bind(image, href, 256, {frame: getFrame()});
    return image;
  }

  function card(href, caption, manualPictures) {
    if (files.isPicture(href)) return picture(href, caption, manualPictures);
    const file = files.parse(href);
    if (!file) return null;
    const panel = element("span", "lockr-card");
    const fallback = file.filename || "Epix Lockr file";
    const title = element("strong", "lockr-title", caption && caption !== href ? caption : fallback);
    const address = element("span", "lockr-address", file.address);
    const button = element("button", "button button-small lockr-toggle", "Preview file");
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    const link = element("a", "lockr-link", file.filename ? "Open source Xite" : "Open in Lockr");
    const target = file.filename ? "epix://" + file.address + "/" : href;
    const local = getFrame().localUrl?.(target);
    link.target = "_top";
    if (local) link.href = local;
    const actions = element("span", "lockr-actions");
    actions.append(button);
    if (local) actions.append(link);
    const status = element("output", "lockr-status");
    const viewer = element("span", "lockr-viewer");
    panel.append(title, address, actions, status, viewer);
    const view = { panel, title, button, status, viewer, href, source: file.filename ? "Xite" : "Lockr", caption: title.textContent };
    reset(view);
    button.addEventListener("click", () => toggle(view));
    if (!manualPictures) watch(view);
    return panel;
  }

  function stop(view) {
    if (!active.delete(view)) return;
    if (manual === view) manual = null;
    view.controller.abort();
    reset(view);
    if (!active.size) {
      removals.disconnect();
      window.removeEventListener("pagehide", close);
    }
  }

  function close() {
    for (const view of active) stop(view);
  }

  function start(view) {
    if (!active.size) {
      removals ??= new MutationObserver(() => {
        for (const entry of active) if (!entry.panel.isConnected) stop(entry);
      });
      removals.observe(document.body, { childList: true, subtree: true });
      window.addEventListener("pagehide", close, {once: true});
    }
    active.add(view);
    view.controller = new AbortController();
    return view.controller.signal;
  }

  function toggle(view) {
    unwatch(view);
    const expanded = view.button.getAttribute("aria-expanded") === "true";
    stop(view);
    if (expanded || !view.panel.isConnected) return;
    if (manual) stop(manual);
    manual = view;
    void open(view, false);
  }

  async function open(view, localOnly) {
    const signal = start(view);
    if (!localOnly) {
      expand(view);
      view.status.textContent = "Checking access…";
    }
    function fail(error) {
      if (signal.aborted) return;
      stop(view);
      // Missing bytes, a revoked grant or a missing viewer leave the ordinary
      // preview action in place. Only a user action may prompt or download.
      if (!localOnly) {
        view.status.textContent = error instanceof Error && !(error instanceof SyntaxError)
          ? error.message : "Could not load this file. Check your connection or open the source Xite.";
      }
    }
    try {
      let player;
      const file = await openFile(links, getFrame(), view.href, signal, localOnly, (type, transfer) => {
        expand(view);
        view.status.textContent = "";
        player = mountPlayback(view.viewer, type, transfer);
      });
      signal.throwIfAborted();
      expand(view);
      view.title.textContent = file.name;
      void addSharing(view.panel, getFrame(), files.parse(view.href), file);
      view.status.textContent = "Opening preview…";
      await showFile(file, view.viewer, view.status, fail, {
        pdfViewer, validAddress: links.validAddress, frame: getFrame(), media: player
      });
    } catch (error) {
      fail(error);
    }
  }

  // Match whole pasted links only. Leave code samples, query strings and
  // surrounding punctuation untouched. Never rewrite attributes as HTML.
  function replaceLinks(node, manualPictures) {
    const text = files.portableText(node.data);
    // Let the two canonical parsers decide which complete tokens are valid.
    const pattern = /(?<![^\s([{"'“])epix:\/\/\S{1,384}(?=\s|$)/g;
    let start = 0;
    const pieces = [];
    for (const match of text.matchAll(pattern)) {
      const href = trimLinkPunctuation(match[0]);
      const panel = card(href, null, manualPictures);
      if (!panel) continue;
      pieces.push(text.slice(start, match.index), panel);
      start = match.index + href.length;
    }
    if (pieces.length) node.replaceWith(...pieces, text.slice(start));
  }

  function mount(body, { manualPictures = false } = {}) {
    if (!body) return;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/(?:epix|https?):\/\//i.test(node.data) && !node.parentElement.closest("a, pre, code, textarea, script, style, [contenteditable], .lockr-card")) nodes.push(node);
    }
    nodes.forEach(node => replaceLinks(node, manualPictures));
    for (const link of body.querySelectorAll("a[href]")) {
      if (link.closest("pre, code, [contenteditable], .lockr-card")) continue;
      const panel = card(files.portableText(link.getAttribute("href")), link.textContent, manualPictures);
      if (panel) link.replaceWith(panel);
    }
  }

  function closeIn(body) {
    for (const panel of body.querySelectorAll?.(".lockr-card") || []) {
      const view = pending.get(panel);
      if (view) unwatch(view);
    }
    for (const view of active) if (body.contains(view.panel)) stop(view);
  }
  return { mount, close, closeIn };
}
