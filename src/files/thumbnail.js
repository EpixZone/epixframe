const maxBytes = 48 * 1024;
const maxSide = 480;

// The thumbnail is optional. Ignore a bad pointer so it cannot break the
// normal file reader. Only an ID may select the separate public object.
export function thumbnailInfo(entry, type) {
  const info = entry.thumbnail;
  if (!info || typeof info !== "object" || Object.keys(info).length !== 3) return;
  if (!type.startsWith("image/") && !type.startsWith("video/")) return;
  const {id, sha512, size} = info;
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || id === entry.id || id === entry.object) return;
  if (typeof sha512 !== "string" || !/^[a-f0-9]{64}$/.test(sha512)) return;
  if (Number.isInteger(size) && size > 0 && size <= maxBytes) return {id, sha512, size};
}

const word = (bytes, at) => bytes[at] * 256 + bytes[at + 1];

function check(ok) {
  if (!ok) throw new Error("Invalid JPEG thumbnail.");
}

// JPEG scan data escapes literal FF bytes and may include restart markers.
// Stop at the next real marker, including another scan in a progressive JPEG.
function scanEnd(bytes, start) {
  let pos = bytes.indexOf(255, start);
  while (pos !== -1) {
    const code = bytes[pos + 1];
    if (code !== 0 && (code < 0xd0 || code > 0xd7)) break;
    pos = bytes.indexOf(255, pos + 2);
  }
  check(pos > start);
  return pos;
}

function frame(bytes, at, size) {
  const height = word(bytes, at + 5);
  const width = word(bytes, at + 7);
  const count = bytes[at + 9];
  check(width > 0 && width <= maxSide && height > 0 && height <= maxSide);
  check(bytes[at + 4] === 8 && (count === 1 || count === 3) && size === 8 + count * 3);
  return count;
}

function segmentEnd(bytes, at, state) {
  const marker = bytes[at + 1];
  const size = word(bytes, at + 2);
  const end = at + 2 + size;
  check(bytes[at] === 255 && size > 2 && end <= bytes.length - 2);
  if (marker === 0xc0 || marker === 0xc2) {
    check(!state.channels);
    state.channels = frame(bytes, at, size);
  } else if (marker === 0xda) {
    const count = bytes[at + 4];
    check(count > 0 && count <= state.channels && size === 6 + count * 2);
    state.scanned = true;
    return scanEnd(bytes, end);
  } else {
    // Only quantization and Huffman tables and restart intervals. Reject
    // comments and APP metadata such as EXIF, including GPS coordinates.
    check(marker === 0xdb || marker === 0xc4 || marker === 0xdd);
  }
  return end;
}

// Check dimensions and marker structure before invoking the browser decoder.
export function checkJpeg(bytes) {
  check(bytes instanceof Uint8Array && bytes.length <= maxBytes);
  check(word(bytes, 0) === 0xffd8 && word(bytes, bytes.length - 2) === 0xffd9);
  const state = {channels: 0, scanned: false};
  let at = 2;
  while (at < bytes.length - 2) at = segmentEnd(bytes, at, state);
  check(state.scanned && at === bytes.length - 2);
}
