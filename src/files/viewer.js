import { trimLinkPunctuation } from "../link-token.js";
import { EncryptedFile, fileKind, openFile, passwordShare } from "./reader.js";
import { fileIcon } from "./file-icons.js";
import { saveArchive } from "./download.js";
import { mountPlayback } from "./playback.js";
import { showFile } from "./stream.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function lockrLink(local, label) {
  const link = element("a", "lockr-link", label);
  link.href = local;
  link.target = "_top";
  return link;
}

function control(name, label) {
  const node = element("button", name);
  node.type = "button";
  node.setAttribute("aria-label", label);
  node.title = label;
  return node;
}

// Keep the source selectable, including in clients where the clipboard
// is unavailable. The disclosure uses ordinary tab order for its link.
function sourceDetails(file, frame) {
  const options = element("span", "lockr-options");
  const more = control("lockr-more", "File details");
  const menu = element("span", "lockr-menu");
  menu.tabIndex = -1;
  const name = element("strong", "lockr-filename", file.filename);
  const address = element("span", "lockr-address", file.address);
  menu.append(name, address);
  // Only a Lockr share carries a catalog ID. A signed Xite path or user
  // slot belongs to its own source and cannot identify a Lockr entry.
  const route = file.watch ? "?Watch/" + file.watch : "";
  const target = "epix://" + file.address + "/" + (file.id ? "?file=" + file.id : route);
  const local = frame.localUrl?.(target);
  if (local) {
    menu.append(lockrLink(local, file.id ? "Open source lockr" : "Open source Xite"));
  }
  options.append(more, menu);
  function show(open) {
    menu.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
  }
  show(false);
  more.addEventListener("click", event => {
    event.stopPropagation();
    more.focus({preventScroll: true});
    show(menu.hidden);
  });
  options.addEventListener("focusout", event => {
    if (!options.contains(event.relatedTarget)) show(false);
  });
  options.addEventListener("keydown", event => {
    if (event.key !== "Escape" || menu.hidden) return;
    event.stopPropagation();
    show(false);
    more.focus({preventScroll: true});
  });
  return {options, menu, name, hide: () => show(false)};
}

function describe(view, file, filenameHint) {
  view.kind = file.id && !file.name && filenameHint ? fileKind({name: filenameHint}) : fileKind(file);
  // Before a grant the card may only have an opaque ID. Never look up
  // metadata just to decide whether to offer the menu action.
  view.canThumbnail = file.id ? ["file", "image", "video"].includes(view.kind) : !!file.thumbnail;
  view.type.replaceChildren(fileIcon(view.kind));
  const name = file.name || file.filename;
  if (name) {
    if (!view.custom) view.title.textContent = name;
    view.source.name.textContent = name;
  }
}

function reset(view) {
  view.viewer.replaceChildren();
  view.source.hide();
  view.downloads = null;
  view.poster = null;
  view.loadingThumbnail = false;
  if (view.canThumbnail) {
    view.thumbnail.textContent = "Show thumbnail";
    view.source.menu.append(view.thumbnail);
  } else {
    view.thumbnail?.remove();
  }
  view.button.setAttribute("aria-expanded", "false");
  const archive = view.kind === "archive";
  const label = archive ? "Download" : "Show";
  view.button.setAttribute("aria-label", label);
  view.button.title = label;
  view.button.replaceChildren(fileIcon(archive ? "download" : "show"), label);
  view.status.textContent = "";
}

function expand(view) {
  view.thumbnail?.remove();
  let action = view.kind === "archive" ? "Cancel download" : "Close preview";
  if (view.downloads?.length) action = "Close preview and remove local download";
  view.button.setAttribute("aria-expanded", "true");
  view.button.setAttribute("aria-label", action);
  view.button.title = action;
  view.button.textContent = "";
}

function imageUrl(blob, signal) {
  const url = URL.createObjectURL(blob);
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), {once: true});
  return url;
}

// The node owns confirmation and checks the signed revision again. Never
// use authoring commands or fall back to deleting an unverified path.
async function removeDownload(view, frame, downloads) {
  view.button.disabled = true;
  try {
    const files = downloads.map(({path, sha512}) => ({
      inner_path: "cors-" + view.address + "/" + path, sha512
    }));
    const result = await frame.cmd("fileRemoveLocal", {files});
    if (!Number.isSafeInteger(result?.removed) || result.removed < 0) throw new Error("Unavailable");
  } catch {
    view.status.textContent = "Preview closed. EpixNet could not remove the local download.";
  } finally {
    view.button.disabled = false;
  }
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

  function card(href, caption, manualPictures, filenameHint) {
    if (passwordShare(links, href)) {
      const local = getFrame().localUrl?.(href);
      const label = caption?.trim() && files.portableText(caption) !== href
        ? caption : "Open password-protected file in Lockr";
      return local ? lockrLink(local, label) : null;
    }
    if (files.isPicture(href)) return picture(href, caption, manualPictures);
    const file = files.parse(href);
    if (!file) return null;
    const panel = element("span", "lockr-card");
    const custom = caption?.trim() && files.portableText(caption) !== href;
    const label = custom ? caption : file.filename || file.watch || "Epix Lockr file";
    const title = element("strong", "lockr-title", label);
    const source = sourceDetails(file, getFrame());
    const header = element("span", "lockr-header");
    const actions = element("span", "lockr-actions");
    const type = element("span", "lockr-type");
    const heading = element("span", "lockr-heading");
    heading.append(type, title);
    const button = control("button button-small lockr-toggle", "Show");
    actions.append(source.options, button);
    header.append(heading, actions);
    const status = element("output", "lockr-status");
    const viewer = element("span", "lockr-viewer");
    panel.append(header, status, viewer);
    const view = {panel, type, title, button, status, viewer, href, source, custom, address: file.address};
    if (file.id) {
      view.thumbnail = element("button", "lockr-thumbnail-toggle");
      view.thumbnail.type = "button";
      view.thumbnail.addEventListener("click", () => toggleThumbnail(view));
    }
    // A Markdown link title can suggest the initial icon and action. The
    // signed catalog still decides what a click can display or download.
    describe(view, file, filenameHint);
    reset(view);
    button.addEventListener("click", () => toggle(view));
    if (!manualPictures && (file.id || view.kind !== "archive")) watch(view);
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
    if (!view.panel.isConnected || view.button.disabled) return;
    const expanded = view.button.getAttribute("aria-expanded") === "true";
    const downloads = view.downloads;
    const poster = view.poster;
    stop(view);
    view.source.hide();
    // Only the explicit close button requests removal. Navigation, errors,
    // switching previews and DOM cleanup just release the active reader.
    if (expanded) {
      if (downloads?.length) void removeDownload(view, getFrame(), downloads);
      return;
    }
    if (manual) stop(manual);
    manual = view;
    void open(view, false, poster);
  }

  async function toggleThumbnail(view) {
    if (!view.panel.isConnected || view.button.getAttribute("aria-expanded") === "true") return;
    unwatch(view);
    const hide = view.loadingThumbnail || view.poster;
    stop(view);
    view.source.hide();
    view.button.focus({preventScroll: true});
    if (hide) return;
    const signal = start(view);
    view.loadingThumbnail = true;
    view.thumbnail.textContent = "Cancel thumbnail";
    view.status.textContent = "Loading thumbnail…";
    try {
      const poster = await files.thumbnail(view.href, signal);
      signal.throwIfAborted();
      const image = element("img", "lockr-thumbnail");
      image.alt = "Thumbnail of " + view.title.textContent;
      image.src = imageUrl(poster.blob, signal);
      await image.decode();
      signal.throwIfAborted();
      view.viewer.replaceChildren(image);
      view.status.textContent = "";
      view.poster = poster;
      view.loadingThumbnail = false;
      view.thumbnail.textContent = "Hide thumbnail";
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof EncryptedFile) view.canThumbnail = false;
      stop(view);
      view.status.textContent = "No public thumbnail is available. You can still open the file.";
    }
  }

  async function open(view, localOnly, poster) {
    const signal = start(view);
    const downloading = !localOnly && view.kind === "archive";
    if (!localOnly) {
      expand(view);
      view.status.textContent = "Checking access…";
    }
    function fail(error) {
      if (signal.aborted) return;
      if (error instanceof EncryptedFile) view.canThumbnail = false;
      stop(view);
      // Missing bytes, a revoked grant or a missing viewer leave the ordinary
      // preview action in place. Only a user action may prompt or download.
      if (!localOnly) {
        const local = error instanceof EncryptedFile && getFrame().localUrl?.(view.href);
        if (local) {
          view.status.replaceChildren("This file is encrypted. ", lockrLink(local, "Open in Lockr"));
          return;
        }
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
        if (poster && type.startsWith("video/")) player.poster = imageUrl(poster.blob, signal);
      }, details => {
        // Opaque Lockr links reveal their type only after catalog verification.
        // An explicit Download is required even when all bytes are cached.
        describe(view, details);
        if (poster?.sha512 !== details.thumbnail?.sha512) poster = null;
        return downloading === (view.kind === "archive");
      });
      signal.throwIfAborted();
      if (!file) return stop(view);
      if (fileKind(file) === "archive") {
        if (downloading) await saveArchive(file, view.status, links.validAddress);
        if (!signal.aborted) stop(view);
        return;
      }
      view.downloads = file.downloads;
      expand(view);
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
      const panel = card(files.portableText(link.getAttribute("href")), link.textContent, manualPictures, link.getAttribute("title"));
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
