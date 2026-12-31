import { captureCursor, insertLinks, codeMirror, writable } from "./attachment-editor.js";
import { createPicker } from "./picker.js";

function toolbar(doc) {
  const bar = doc.createElement("span");
  bar.className = "epix-attachments";
  function action(label, name) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "epix-" + name;
    button.textContent = label;
    bar.append(button);
    return button;
  }
  const attach = action("Attach from Lockr", "attach");
  attach.title = "Choose files, upload to Lockr or paste a file in the editor";
  const svg = "http://www.w3.org/2000/svg";
  const icon = doc.createElementNS(svg, "svg");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("viewBox", "0 0 24 24");
  const path = doc.createElementNS(svg, "path");
  path.setAttribute("d", "M20 11 11 20a6 6 0 0 1-8.5-8.5L12 2a4 4 0 0 1 5.7 5.7l-9.5 9.5a2 2 0 0 1-2.8-2.8l8.5-8.5");
  icon.append(path);
  attach.prepend(icon);
  const status = doc.createElement("span");
  status.setAttribute("role", "status");
  const progress = doc.createElement("progress");
  progress.setAttribute("aria-label", "Uploading to Lockr");
  progress.max = 100;
  progress.hidden = true;
  bar.append(progress, status);
  const cancel = action("Cancel", "attach-cancel");
  cancel.hidden = true;
  return {bar, attach, status, progress, cancel};
}

function paint(ui, {status, percent, busy, connected, waiting}) {
  const {attach, cancel, progress} = ui;
  let label = "Attach from Lockr";
  if (busy) label = connected ? "View in Lockr" : "Retry";
  attach.lastChild.textContent = label;
  ui.status.textContent = status + (waiting ? " " + waiting + " queued." : "");
  progress.hidden = percent === undefined;
  if (!progress.hidden) progress.value = percent;
  cancel.hidden = !busy && !connected;
  cancel.textContent = busy ? "Cancel" : "Stop automatic uploads";
}

function getFiles(transfer) {
  const files = Array.from(transfer?.files || []);
  if (files.length) return files;
  return Array.from(transfer?.items || []).filter(item => item.kind === "file")
    .map(item => item.getAsFile()).filter(Boolean);
}

function bindEditor(editor, options) {
  const ui = toolbar(editor.ownerDocument);
  const picker = createPicker({
    ...options,
    update(state) {
      paint(ui, state);
      options.onBusy?.(editor, state.busy);
    },
    insert: (links, cursor) => insertLinks(editor, options, links, cursor)
  });
  function add(files) {
    if (!writable(editor, options)) return;
    picker.add(files, captureCursor(editor, options));
  }
  ui.attach.addEventListener("click", () => add([]));
  ui.cancel.addEventListener("click", () => picker.cancel());
  // Preserve the rich editor's insertion point while opening the picker.
  ui.attach.addEventListener("mousedown", event => event.preventDefault());
  let wrapper;
  function mount() {
    const next = codeMirror(editor, options)?.getWrapperElement?.();
    if (ui.bar.isConnected && wrapper === next) return;
    wrapper = next;
    if (options.mount) options.mount(editor, ui.bar);
    else (wrapper?.closest(".EasyMDEContainer") || wrapper || editor).after(ui.bar);
  }
  return {
    ...picker, mount, add,
    contains: node => editor.contains(node) || wrapper?.contains(node),
    remove() { picker.cancel(); ui.bar.remove(); }
  };
}

function observe(root, selector, options, editors) {
  const installed = new Set();
  function attach(editor) {
    if (!editor.isConnected || !root.contains(editor) || editors.has(editor)) return;
    const controller = bindEditor(editor, options);
    editors.set(editor, controller);
    installed.add(editor);
    controller.mount();
  }
  function clear(editor) {
    installed.delete(editor);
    const controller = editors.get(editor);
    editors.delete(editor);
    controller.remove();
  }
  function scan(node) {
    if (node.matches?.(selector)) attach(node);
    node.querySelectorAll?.(selector).forEach(attach);
  }
  function scanAdded(record) {
    for (const node of record.addedNodes) {
      if (node.nodeType === 1 && root.contains(node)) scan(node);
    }
  }
  const observer = new MutationObserver(records => {
    for (const editor of installed) {
      if (!editor.isConnected || !root.contains(editor)) clear(editor);
      else editors.get(editor).mount();
    }
    if (selector) records.forEach(scanAdded);
    else attach(root);
  });
  observer.observe(root.ownerDocument || root, {childList: true, subtree: true});
  if (selector) scan(root);
  else attach(root);
  return () => {
    observer.disconnect();
    for (const editor of installed) clear(editor);
  };
}

export function createAttachments(getFrame, links, defaultAddress) {
  const editors = new Map();

  function attachmentsPending(container) {
    for (const [editor, controller] of editors) {
      if (container?.contains(editor) && controller.pending()) return true;
    }
    return false;
  }

  function cancelAttachments(container) {
    for (const [editor, controller] of editors) {
      if (container?.contains(editor)) controller.cancel();
    }
  }

  function installAttachments(root, selector, options = {}) {
    const address = options.address || defaultAddress;
    if (!links.validAddress(address)) throw new TypeError("Expected a trusted Lockr picker address.");
    const owner = root.ownerDocument || root;
    const controls = new AbortController();
    const {signal} = controls;
    const disconnect = observe(root, selector, {...options, validAddress: links.validAddress, address, getFrame}, editors);
    function capture(event) {
      if (event.defaultPrevented) return;
      const transfer = event.clipboardData || event.dataTransfer;
      const dragging = event.type === "dragover";
      const files = dragging ? [] : getFiles(transfer);
      if (!files.length && !(dragging && Array.from(transfer?.types || []).includes("Files"))) return;
      for (const [editor, controller] of editors) {
        if (!root.contains(editor) || !controller.contains(event.target)) continue;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (files.length) controller.add(files);
        return;
      }
    }
    for (const name of ["paste", "drop", "dragover"]) {
      owner.addEventListener(name, capture, {capture: true, signal});
    }
    owner.addEventListener("submit", event => {
      if (attachmentsPending(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, {capture: true, signal});
    owner.addEventListener("reset", event => cancelAttachments(event.target), {signal});
    const cancel = () => cancelAttachments(root);
    owner.defaultView?.addEventListener("pagehide", cancel, {signal});
    return () => { controls.abort(); disconnect(); };
  }

  return {installAttachments, attachmentsPending, cancelAttachments};
}
