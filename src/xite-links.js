import { trimLinkPunctuation } from "./link-token.js";

// Pure link helpers. Parsing a link never connects to a wrapper or requests a file.
function validAddress(value) {
  if (typeof value !== 'string') return false;
  const hybrid = value.length === 63;
  if ((!hybrid && value.length !== 43) || !value.startsWith('epix1')) return false;
  const words = [3, 3, 3, 3, 0, 5, 16, 9, 24];
  for (const letter of value.slice(5)) {
    const word = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.indexOf(letter);
    if (word < 0) return false;
    words.push(word);
  }
  if (hybrid && (words.at(-7) & 15)) return false;
  return polymod(words) === (hybrid ? 0x2bc830a3 : 1);
}

function polymod(words) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  for (const word of words) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ word;
    for (const [bit, generator] of generators.entries()) {
      if ((top >>> bit) & 1) checksum ^= generator;
    }
  }
  return checksum;
}

// Validate raw paths before any URL parser can collapse dot segments.
// Exclude wrapper capabilities even if the caller accepts the destination.
function splitRef(ref) {
  if (typeof ref !== 'string' || ref.length > 2048) return null;
  const watch = /^epix:\/\/(epix1[a-z0-9]{38,58})(\/\?Watch\/[a-zA-Z0-9_-]{1,128})$/.exec(ref);
  if (watch && validAddress(watch[1])) return { address: watch[1], path: watch[2] };
  const parts = /^epix:\/\/(epix1[a-z0-9]{38,58})(\/[a-zA-Z0-9_.~/-]*(?:\?[a-zA-Z0-9_.~=&-]+)?)$/.exec(ref);
  if (!parts || !validAddress(parts[1])) return null;
  if (/\/{2}|\/\.\.?(?:[/?]|$)|[?&](?:ajax_key|wrapper_nonce|access_token|auth|token|session)=/i.test(parts[2])) return null;
  return { address: parts[1], path: parts[2] };
}

// Match the node's public_file slot policy before sending a read or write.
export function validPublicSlot(directory, filename) {
  return typeof directory === 'string' && typeof filename === 'string'
    && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix$/.test(directory)
    && filename !== 'content.json' && /^[a-z][a-z0-9._-]{0,63}$/.test(filename);
}

function parsePublicFile(href) {
  const ref = splitRef(href);
  if (!ref) return null;
  const match = /^\/data\/users\/([^/]+)\/([^/?]+)\?sha512=([0-9a-f]{64})$/.exec(ref.path);
  if (!match || !validPublicSlot(match[1], match[2])) return null;
  return { address: ref.address, directory: match[1], filename: match[2], sha512: match[3] };
}

function toEpix(href) {
  if (typeof href !== 'string' || href.length > 2048) return null;
  const web = /^https?:\/\/(\[::1\]|[a-z0-9.-]+)(?::(\d{1,5}))?(\/.*)$/i.exec(href);
  if (!web || (web[2] && (+web[2] < 1 || +web[2] > 65535))) return null;
  const host = web[1].toLowerCase();
  let target;
  if (['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    target = web[3].slice(1);
  } else {
    const alias = /^(epix1[a-z0-9]+)\.(?:content\.)?epix$/.exec(host);
    const local = /^(epix1[a-z0-9]{58})\.localhost$/.exec(host);
    const legacy = /^epix-(epix1[a-z0-9]{38})\.localhost$/.exec(host);
    const address = (alias || local || legacy)?.[1];
    if (!address) return null;
    target = address + web[3];
  }
  const ref = 'epix://' + target;
  return splitRef(ref) ? ref : null;
}

// Use the trusted wrapper origin. The content iframe can be on another host.
function toLocal(ref, origin) {
  const parts = splitRef(ref);
  if (!parts || typeof origin !== 'string') return null;
  let node;
  try {
    node = new URL(origin);
  } catch {
    return null;
  }
  if (node.origin !== origin || !/^https?:$/.test(node.protocol)) return null;
  if (node.hostname.endsWith('.epix')) {
    node.hostname = parts.address + '.epix';
    return node.origin + parts.path;
  }
  return node.origin + '/' + parts.address + parts.path;
}

// Track Markdown code even outside the pasted selection. All offsets are
// in the original draft so multiple replacements do not shift the range.
function portableText(text, accepts, start = 0, end = text.length) {
  if (!/https?:\/\//i.test(text)) return text;
  let fence = "";
  return text.replace(/^.*$/gm, (line, offset) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !line.slice(marker[0].length).trim()) fence = "";
      return line;
    }
    if (marker) {
      fence = marker[1];
      return line;
    }
    if (/^(?: {4}|\t)/.test(line) || offset + line.length <= start || offset >= end) return line;
    return convertLine(line, accepts, start - offset, end - offset);
  });
}

function convertLine(line, accepts, start, end) {
  let code = 0;
  const tokens = /`+|(?<![^\s([{"'“<])https?:\/\/[^\s<>"'`]+/gi;
  return line.replace(tokens, (token, index) => {
    if (token[0] === "`") {
      if (!code || code === token.length) code = code ? 0 : token.length;
      return token;
    }
    if (code || index < start || token.length > 2048) return token;
    const href = trimLinkPunctuation(token);
    if (index + href.length > end) return token;
    const ref = toEpix(href);
    return ref && accepts(ref) ? ref + token.slice(href.length) : token;
  });
}

// Parse in the surrounding Markdown so a paste into a code sample stays
// literal. Only replace the selection, leaving earlier text and undo intact.
function portablePaste(value, start, end, pasted, accepts) {
  const suffix = value.slice(end);
  const draft = value.slice(0, start) + pasted + suffix;
  const converted = portableText(draft, accepts, start, start + pasted.length);
  return converted.slice(start, converted.length - suffix.length);
}

function insertRich(editor, pasted, accepts) {
  const doc = editor.ownerDocument;
  const anchor = doc.getSelection()?.anchorNode;
  const element = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
  if (editor !== doc.activeElement || !editor.contains(anchor) || element?.closest('code, pre')) return false;
  const converted = portableText(pasted, accepts);
  return converted !== pasted && doc.execCommand?.('insertText', false, converted);
}

function insertPlain(editor, pasted, accepts) {
  const doc = editor.ownerDocument;
  const { selectionStart: start, selectionEnd: end } = editor;
  if (start == null || typeof editor.setRangeText !== 'function') return false;
  const converted = portablePaste(editor.value, start, end, pasted, accepts);
  if (converted === pasted) return false;
  if (editor === doc.activeElement && doc.execCommand?.('insertText', false, converted)) return true;
  editor.setRangeText(converted, start, end, 'end');
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

// Opt in on a single editor, or delegate to matching editors under a root.
// Native text insertion keeps an undo step and never interprets pasted HTML.
function installPaste(root, accepts, selector) {
  function onPaste(event) {
    if (event.defaultPrevented) return;
    const editor = selector ? event.target.closest?.(selector) : root;
    if (!editor || editor.readOnly || editor.disabled) return;
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    const insert = editor.isContentEditable ? insertRich : insertPlain;
    if (!insert(editor, pasted, accepts)) return;
    event.preventDefault();
    // Rich editors can insert the original clipboard data a second time.
    if (editor.isContentEditable) event.stopImmediatePropagation();
  }
  root.addEventListener('paste', onPaste);
  return () => root.removeEventListener('paste', onPaste);
}

export const xiteLinks = Object.freeze({
  validAddress, parsePublicFile, toEpix, toLocal, portableText, portablePaste, installPaste
});
