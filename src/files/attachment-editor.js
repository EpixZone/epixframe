// Keep editable text in the host. Neither a selection nor surrounding draft
// content needs to cross the picker port.
export function codeMirror(editor, options) {
  return options.getCodeMirror?.(editor) || editor._mdeInstance?.codemirror ||
    editor.nextElementSibling?.CodeMirror ||
    editor.closest(".EasyMDEContainer")?.querySelector(".CodeMirror")?.CodeMirror;
}

export function writable(editor, options) {
  if (!editor.isConnected || editor.disabled || editor.readOnly || editor.matches(":disabled")) return false;
  const cm = codeMirror(editor, options);
  if (cm) return !cm.getOption?.("readOnly");
  return editor.isContentEditable || typeof editor.setRangeText === "function";
}

export function captureCursor(editor, options) {
  const cm = codeMirror(editor, options);
  if (cm) return {value: cm.getValue(), index: cm.indexFromPos(cm.getCursor("to"))};
  if (!editor.isContentEditable) return {value: editor.value, index: editor.selectionEnd};
  const selection = editor.ownerDocument.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.focusNode)) return {};
  const range = selection.getRangeAt(0).cloneRange();
  range.collapse(false);
  return {range};
}

function insertRich(editor, cursor, text) {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  const range = cursor.range || doc.createRange();
  if (!cursor.range || !editor.contains(range.startContainer)) {
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  const node = doc.createTextNode(" " + text.replaceAll("\n", " ") + " ");
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function insertPlain(editor, cm, cursor, text) {
  const value = cm ? cm.getValue() : editor.value;
  // The user can keep editing while a file uploads. In that case append
  // at the current caret, without replacing any newly typed words.
  const current = cm ? cm.indexFromPos(cm.getCursor("to")) : editor.selectionEnd;
  const start = (value === cursor.value ? cursor.index : current) ?? value.length;
  const prefix = start && !/\s/.test(value[start - 1]) ? "\n" : "";
  const suffix = start < value.length && !/\s/.test(value[start]) ? "\n" : "";
  const block = prefix + text + suffix;
  if (cm) {
    const at = cm.posFromIndex(start);
    cm.replaceRange(block, at, at, "paste");
    cm.save?.();
  } else {
    editor.setRangeText(block, start, start, "end");
  }
}

export function insertLinks(editor, options, links, cursor) {
  if (!writable(editor, options)) return false;
  const text = links.join("\n");
  const cm = codeMirror(editor, options);
  if (editor.isContentEditable && !cm) insertRich(editor, cursor, text);
  else insertPlain(editor, cm, cursor, text);
  editor.dispatchEvent(new Event("input", {bubbles: true}));
  return true;
}
