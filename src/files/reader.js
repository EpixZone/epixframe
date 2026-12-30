import { localObjects, MediaTransfer } from "./transfer.js";
import { choices } from "./tracks.js";
import { validateVtt } from "./choices.js";
import { thumbnailInfo, checkJpeg } from "./thumbnail.js";

// The reader accepts signed public slots and digest-pinned Xite assets.
// Lockr links resolve either a named public file or legacy numbered objects.
const MiB = 1024 * 1024;
// Only the old numbered-object layout uses a byte-sized part number.
const legacyParts = 256;
const catalogPath = "data/catalog.json";
const fileId = /^[a-f0-9]{32}$/;
const isHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const passiveExtensions = new Set([
  "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "tif", "tiff", "ico", "heic", "heif",
  "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "webm", "mp4", "m4v", "mov",
  "ogv", "mkv", "avi", "pdf", "zip", "7z", "tar", "gz", "bz2", "xz", "rar", "txt", "md", "csv", "tsv", "bin"
]);
const zipType = "application/zip";
const extensions = new Map(Object.entries({
  webm: "video/webm", mp4: "video/mp4", m4v: "video/mp4", ogv: "video/ogg", mov: "video/quicktime",
  webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif",
  mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
  wav: "audio/wav", flac: "audio/flac", weba: "audio/webm", aac: "audio/aac", pdf: "application/pdf",
  zip: zipType
}));
const mediaTypes = new Set(extensions.values());
const aliases = new Map([["video/x-m4v", "video/mp4"], ["audio/mp3", "audio/mpeg"], ["audio/x-m4a", "audio/mp4"],
  ["audio/x-wav", "audio/wav"], ["audio/x-flac", "audio/flac"], ["audio/x-aac", "audio/aac"],
  ["application/x-zip-compressed", zipType]]);

function mediaType({ type, filename, name = filename }) {
  const fallback = extensions.get(/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase());
  if (!type || type === "application/octet-stream") return fallback;
  const declared = mediaTypes.has(type) ? type : aliases.get(type);
  // A conflicting catalog type must never send a ZIP into an inline viewer.
  if (fallback === zipType && declared !== zipType) return;
  return declared;
}

// A Lockr id alone does not disclose its type. Only the verified catalog
// may upgrade the generic action to a media preview or an archive download.
export function fileKind(file) {
  if (file.watch) return "video";
  const type = mediaType(file);
  if (type === zipType) return "archive";
  if (type === "application/pdf") return "pdf";
  return type?.split("/")[0] ?? "file";
}

function check(ok, message = "The signed file information is invalid.") {
  if (!ok) throw new Error(message);
}

function declaration(info, maximum = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(info?.size) && info.size > 0 && info.size <= maximum);
  check(isHash(info.sha512));
  return info;
}

async function digest(bytes) {
  if (globalThis.crypto?.subtle) {
    const hash = await crypto.subtle.digest("SHA-512", bytes);
    return Array.from(new Uint8Array(hash, 0, 32), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  if (globalThis.ethers) return ethers.sha512(bytes).slice(2, 66);
  throw new Error("Use a secure EpixNet tab to verify this preview, or open the file in Lockr.");
}

// fileNeed verifies the node's current version. Also compare each response
// to the same snapshot, so a sync cannot mix versions during playback.
async function verified(request, path, info, binary, localOnly) {
  if (!localOnly) {
    check(await request("fileNeed", { inner_path: path, max_bytes: info.size }) === "ok", "This file is unavailable.");
  }
  const result = await request("fileGet", {
    inner_path: path, required: false, format: binary ? "base64" : "text", max_bytes: info.size
  });
  check(typeof result === "string", "The file has not arrived. Try again.");
  const expected = binary ? 4 * Math.ceil(info.size / 3) : info.size;
  check(result.length <= expected);
  const bytes = binary ? Uint8Array.from(atob(result), c => c.codePointAt(0)) : new TextEncoder().encode(result);
  check(bytes.length === info.size && await digest(bytes) === info.sha512,
    "The file changed or is incomplete. Close and reopen the preview.");
  return binary ? bytes : JSON.parse(result);
}

// The catalog and both optional pages must belong to the same signed root.
// Never scan other folders or treat a missing pointer as a legacy catalog.
async function indexedFile(id, declarations, request, signal, localOnly, pages) {
  async function page(path) {
    const info = declaration(declarations?.[path], 8 * MiB);
    const document = await verified(request, path, info, false, localOnly);
    signal.throwIfAborted();
    return document;
  }

  const lookup = await page("data/lookup/" + id.slice(0, 2) + ".json");
  const locations = lookup?.locations;
  check(lookup?.version === 1 && locations && typeof locations === "object" && !Array.isArray(locations));
  check(Object.hasOwn(locations, id), "This file is no longer available.");
  const token = locations[id];
  check(typeof token === "string" && fileId.test(token));
  if (pages !== undefined) check(Array.isArray(pages) && pages.length <= 100_000 && pages.includes(token));
  const folder = await page("data/folders/" + token + ".json");
  return selected(folder, id, 4096);
}

export class EncryptedFile extends Error {
  constructor() {
    super("This file is encrypted. Open it in Lockr to unlock it.");
  }
}

// A password share is a navigation target only. Preserve its wrapped key
// without requesting a grant or sending it to the inline reader.
export function passwordShare(links, href) {
  if (typeof href !== "string" || href.length > 256) return false;
  const match = /^epix:\/\/(epix1[a-z0-9]{38,58})\/\?file=[a-f0-9]{32}&share=v1\.[A-Za-z0-9_-]{117}[AQgw]$/.exec(href);
  return !!match && links.validAddress(match[1]);
}

function lockrChoices(catalog, entry, limit) {
  return choices(entry.playback, (row, caption) => {
    check(typeof row.id === "string" && fileId.test(row.id) && row.id !== entry.id && isHash(row.sha512));
    const track = selected(catalog, row.id, limit, caption ? "caption" : "video");
    check(track.layout && track.sha512 === row.sha512 && (track.folder ?? null) === (entry.folder ?? null));
    check(!track.object || track.object !== (entry.object ?? entry.id));
    return track;
  });
}

function selectedType(entry, related) {
  const type = related === "caption" ? "text/vtt" : mediaType(entry);
  check(type, "No inline preview for this format. Open the file in Lockr.");
  if (related === "caption") {
    check(/\.vtt$/i.test(entry.name) && entry.size <= MiB);
    check(["", "text/plain", "text/vtt", "application/octet-stream"].includes(entry.type ?? ""));
  }
  if (related === "video") check(type.startsWith("video/"));
  return type;
}

function selected(catalog, id, limit = 100_000, related) {
  check(catalog?.version === 1 && Array.isArray(catalog.files) && catalog.files.length <= limit);
  const files = catalog.files.filter(file => file?.id === id);
  check(files.length === 1, "This file is no longer available.");
  const entry = files[0];
  if (["envelope", "sealed", "auxiliary"].some(field => Object.hasOwn(entry, field))) throw new EncryptedFile();
  check(typeof entry.name === "string" && entry.name.length > 0 && entry.name.length <= 255 &&
    !/[\\/\p{Cc}\p{Cf}]/u.test(entry.name));
  check(Number.isSafeInteger(entry.size) && entry.size > 0);
  const object = entry.object ?? id;
  check(typeof object === "string" && fileId.test(object));
  const type = selectedType(entry, related);
  const details = {name: entry.name, size: entry.size, type};
  if (!related && type.startsWith("video/") && entry.playback) details.tracks = lockrChoices(catalog, entry, limit);
  const thumbnail = thumbnailInfo(entry, type);
  if (thumbnail) details.thumbnail = thumbnail;
  if (Object.hasOwn(entry, "layout")) {
    check(!Object.hasOwn(entry, "path") && isHash(entry.sha512));
    details.layout = entry.layout;
    details.sha512 = entry.sha512;
    if (entry.layout === 4) return {...details, object, folder: entry.folder};
    const dot = entry.name.lastIndexOf(".");
    check(entry.layout === 3 && !Object.hasOwn(entry, "object") && dot > 0 &&
      passiveExtensions.has(entry.name.slice(dot + 1).toLowerCase()));
    return {...details, folder: entry.folder};
  }
  check(Math.ceil(entry.size / MiB) <= legacyParts);
  return {...details, object};
}

function segment(name) {
  check(typeof name === "string" && name.length > 0 && name === name.trim() &&
    !name.startsWith(".") && !name.endsWith(".") && !/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name));
  check(name.toLowerCase() !== "content.json");
  check(!/^(?:con|prn|aux|nul|conin\$|conout\$|git~1|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
  check(new TextEncoder().encode(name).length <= 255);
  return name;
}

// Build the path only from signed folder IDs and single names. The root
// must delegate this exact directory to its own child manifest.
function objectPath(root, id) {
  return directChild(root, "data/public/objects/" + id.slice(0, 2) + "/", id + ".bin");
}

function publicPath(root, folders, entry) {
  if (entry.layout === 4) return objectPath(root, entry.object);
  check(Array.isArray(folders) && folders.length <= 100_000);
  const index = new Map();
  for (const folder of folders) {
    check(typeof folder?.id === "string" && fileId.test(folder.id) && !index.has(folder.id));
    index.set(folder.id, folder);
  }
  const parts = [];
  let id = entry.folder;
  while (id !== null) {
    const folder = index.get(id);
    check(folder && parts.length < 8 && folder.name?.length <= 60);
    parts.unshift(segment(folder.name));
    id = folder.parent;
  }
  return directChild(root, ["data/public", ...parts].join("/") + "/", segment(entry.name));
}

function directChild(root, directory, filename) {
  const manifest = directory + "content.json";
  const rule = root.includes?.[manifest];
  check(rule?.optional_page === true && rule.includes_allowed === false && rule.files_allowed === "^$");
  check(isHash(rule.page_sha512));
  const path = directory + filename;
  check(new TextEncoder().encode(path).length <= 2048 && !root.files?.[path] && !root.files_optional?.[path]);
  return {path, filename, manifest, pageHash: rule.page_sha512, address: root.address};
}

// The catalog and a locally cached page can belong to different revisions.
// Check the direct parent pin even when the node already has the file.
async function verifyPage({filename, manifest, pageHash, address}, details, request, localOnly) {
  const limit = 8 * MiB;
  if (!localOnly) check(await request("fileNeed", {inner_path: manifest}) === "ok", "Folder page unavailable.");
  const raw = await request("fileGet", {inner_path: manifest, required: false, max_bytes: limit});
  check(typeof raw === "string" && raw.length <= limit, "Folder page unavailable.");
  const bytes = new TextEncoder().encode(raw);
  check(bytes.length <= limit && await digest(bytes) === pageHash, "Folder changed. Reopen the preview.");
  const page = JSON.parse(raw);
  check(page?.address === address && page.inner_path === manifest && !page.files?.[filename]);
  const entry = declaration(page.files_optional?.[filename]);
  check(entry.size === details.size && entry.sha512 === details.sha512);
}

// Check the selected object's directory once. The signed snapshot still
// governs every range, and a later eviction must never start a download.
async function heldChunks(request, prefix, size, declarations, localOnly) {
  const entries = await request("dirList", { inner_path: prefix.slice(0, -1), stats: true }).catch(() => null);
  const held = localObjects(Array.isArray(entries) ? entries : [], size);
  return held.map((state, i) => {
    const info = declaration(declarations?.[prefix + i + ".bin"], MiB);
    check(info.size === Math.min(MiB, size - i * MiB));
    if (localOnly) check(state === "h", "File is not fully downloaded.");
    return state;
  });
}

function isMedia(type) {
  return type?.startsWith("audio/") || type?.startsWith("video/");
}

function monitor(onMedia, type, options) {
  if (!onMedia || !isMedia(type)) return;
  options.signal.throwIfAborted();
  const transfer = new MediaTransfer(options);
  onMedia(type, transfer);
  return transfer;
}

// EpixNet verifies an exact range against the pinned declaration. Reading
// the first frame of a movie never requests the entire file.
async function publicReader(details, target, request, signal, localOnly, onMedia) {
  const {path} = target;
  if (target.manifest) await verifyPage(target, details, request, localOnly);
  const info = declaration(await request("optionalFileInfo", {inner_path: path}));
  check(info.inner_path === path && info.size === details.size);
  check(info.sha512 === details.sha512, "This file changed. Reopen the preview.");
  if (localOnly) check(info.is_downloaded === true, "File is not fully downloaded.");
  const {size, sha512} = info;
  const transfer = monitor(onMedia, details.type, {size, path, request, signal});
  if (info.is_downloaded === true) transfer?.verified(0);

  async function read(start, end) {
    signal.throwIfAborted();
    const length = end - start;
    check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
      start >= 0 && end <= size && length > 0 && length <= MiB, "Invalid byte range.");
    transfer?.begin(0, start);
    const result = await request("fileReadRange", {
      inner_path: path, offset: start, length, sha512, local_only: localOnly,
      ...(!localOnly && target.manifest && {mirror: true})
    });
    check(typeof result === "string" && result.length === 4 * Math.ceil(length / 3), "Range unavailable.");
    const bytes = Uint8Array.from(atob(result), c => c.codePointAt(0));
    check(bytes.length === length, "Incomplete file range.");
    if (length === size) {
      check(await digest(bytes) === sha512, "The file changed. Reopen the preview.");
      signal.throwIfAborted();
      transfer?.verified(0);
    }
    transfer?.served(start, end);
    return bytes;
  }

  async function materialize() {
    if (localOnly) return;
    check(await request("fileNeed", {inner_path: path, max_bytes: size}) === "ok", "This file is unavailable.");
    localOnly = true;
  }
  return {...details, read, materialize, signal, downloads: [{path, sha512}]};
}

async function reader(details, declarations, request, signal, localOnly, onMedia) {
  const { object, size } = details;
  const prefix = "data/objects/" + object + "/";
  const objects = localOnly || (onMedia && isMedia(details.type))
    ? await heldChunks(request, prefix, size, declarations, localOnly) : null;
  const transfer = monitor(onMedia, details.type, {size, path: prefix, request, signal, objects});
  signal.throwIfAborted();
  const cache = new Map();
  signal.addEventListener("abort", () => cache.clear(), { once: true });
  async function chunk(index) {
    signal.throwIfAborted();
    if (!cache.has(index)) {
      const path = prefix + index + ".bin";
      const info = declaration(declarations?.[path], MiB);
      check(info.size === Math.min(MiB, size - index * MiB));
      transfer?.begin(index);
      const data = await verified(request, path, info, true, localOnly);
      transfer?.verified(index);
      signal.throwIfAborted();
      if (cache.size === 2) cache.delete(cache.keys().next().value);
      cache.set(index, data);
    }
    return cache.get(index);
  }

  // Serialize concurrent PDF and player requests. Every caller receives
  // a separate transferable buffer, including ranges across a chunk edge.
  let pending = Promise.resolve();
  function read(start, end) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || start >= end || end > size || end - start > MiB) {
      return Promise.reject(new Error("Invalid byte range."));
    }
    transfer?.queue(start, end);
    const result = pending.then(async () => {
      const index = Math.floor(start / MiB);
      const first = await chunk(index);
      const split = (index + 1) * MiB;
      const second = end > split ? await chunk(index + 1) : null;
      signal.throwIfAborted();
      const bytes = new Uint8Array(end - start);
      bytes.set(first.subarray(start % MiB, end - index * MiB));
      if (second) bytes.set(second.subarray(0, end - split), split - start);
      transfer?.served(start, end);
      return bytes;
    });
    pending = result.catch(() => {});
    return result;
  }
  // Bind a close request to the catalog revision that supplied these
  // chunks. The node skips chunks which are not present locally.
  const downloads = Array.from({length: Math.ceil(size / MiB)}, (_, i) => {
    const path = prefix + i + ".bin";
    return {path, sha512: declaration(declarations?.[path], MiB).sha512};
  });
  return { ...details, read, signal, downloads };
}
// Only ordinary, relative paths in the signed root are eligible. User
// directories must go through publicFileGet and its separate slot policy.
function assetName(path) {
  if (path.startsWith("data/users/") || path.startsWith("merged-") || path.startsWith("cors-")) return null;
  const parts = path.split("/");
  if (parts.some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*$/.test(part))) return null;
  return parts.at(-1);
}

function parseAsset(links, href) {
  const match = /^epix:\/\/(epix1[a-z0-9]{38,58})\/([^?]+)\?sha512=([0-9a-f]{64})$/.exec(href);
  if (!match || !links.validAddress(match[1])) return null;
  const [, address, path, sha512] = match;
  const filename = assetName(path);
  if (!mediaType({name: filename})) return null;
  return { address, path, filename, sha512 };
}

export function parseFile(links, href) {
  if (typeof href !== "string" || href.length > 384) return null;
  const watch = /^epix:\/\/(epix1[a-z0-9]{38,58})\/\?Watch\/([a-zA-Z0-9_-]{1,128})$/.exec(href);
  if (watch && links.validAddress(watch[1])) return {address: watch[1], watch: watch[2]};
  const slot = links.parsePublicFile(href);
  if (slot) return mediaType({name: slot.filename}) ? slot : null;
  const match = /^epix:\/\/(epix1[a-z0-9]{38,58})\/\?file=([0-9a-f]{32})$/.exec(href);
  if (match && links.validAddress(match[1])) return { address: match[1], id: match[2] };
  return parseAsset(links, href);
}

// PublicFileGet verifies the signed declaration, policy and digest on the node.
// Never point an element at the raw HTTP path of a permissioned file.
async function openSlot(link, href, frame, signal, localOnly, onMedia, request) {
  const maximum = 256 * 1024;
  const data = localOnly ? await frame.publicFileGetLocal(href) : await frame.publicFileGet(href);
  signal.throwIfAborted();
  check(typeof data === "string" && data.length > 0 && data.length <= 4 * Math.ceil(maximum / 3),
    "The signed file is unavailable.");
  const bytes = Uint8Array.from(atob(data), character => character.codePointAt(0));
  check(bytes.length > 0 && bytes.length <= maximum, "Invalid signed file size.");
  const path = "data/users/" + link.directory + "/" + link.filename;
  const transfer = monitor(onMedia, mediaType({name: link.filename}), {size: bytes.length, path, request, signal});
  return buffered(link.filename, bytes, signal, transfer, [{path, sha512: link.sha512}]);
}

function buffered(name, bytes, signal, transfer, downloads) {
  transfer?.verified(0);
  return {
    name, type: mediaType({name}), size: bytes.length, signal, downloads,
    async read(start, end) {
      signal.throwIfAborted();
      check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
        start >= 0 && start < end && end <= bytes.length, "Invalid byte range.");
      transfer?.served(start, end);
      return bytes.slice(start, end);
    }
  };
}

// Cards entering the viewport together can share an in-flight siteInfo read.
// Never retain the result. The node also rechecks access on each file read.
const pendingInfo = new WeakMap();

function currentInfo(frame) {
  if (!pendingInfo.has(frame)) {
    const request = Promise.resolve(frame.siteInfo()).finally(() => pendingInfo.delete(frame));
    pendingInfo.set(frame, request);
  }
  return pendingInfo.get(frame);
}

async function access(link, frame, signal, localOnly) {
  signal.throwIfAborted();

  if (localOnly) {
    const permissions = (await currentInfo(frame))?.settings?.permissions;
    check(Array.isArray(permissions) && permissions.includes("Cors:" + link.address), "No existing grant.");
  } else {
    const grant = await frame.corsPermission(link.address).catch(() => null);
    check(grant === "ok", "Access was not granted. Allow the source Xite and try again.");
  }
  signal.throwIfAborted();
  const prefix = "cors-" + link.address + "/";
  async function request(command, params) {
    signal.throwIfAborted();
    const result = await frame.cmd(command, { ...params, inner_path: prefix + params.inner_path });
    signal.throwIfAborted();
    return result;
  }
  return request;
}

export async function openFile(links, frame, href, signal, localOnly, onMedia, onDetails) {
  const link = parseFile(links, href);
  check(link, "Invalid shared file link.");
  const request = await access(link, frame, signal, localOnly);
  signal.throwIfAborted();
  const file = link.directory
    ? await openSlot(link, href, frame, signal, localOnly, onMedia, request)
    : await openManifest(link, request, signal, localOnly, onMedia, onDetails);
  return file && { ...file, localOnly };
}

// Resolve the Watch convention from signed JSON only. A Watch link follows
// the publisher's catalog at open time. Pin the chosen revision for the
// rest of this reader, exactly like an explicitly digest-pinned URL.
async function watchAsset(root, id, request, localOnly) {
  const pages = Object.keys(root.files ?? {}).filter(path =>
    /^data\/catalog\/[a-zA-Z0-9_-]{1,128}\.json$/.test(path));
  check(pages.length > 0 && pages.length <= 64, "Video catalog unavailable.");
  let budget = 8 * MiB;
  for (const path of pages) budget -= declaration(root.files[path], budget).size;
  let selected;
  for (const path of pages) {
    const page = await verified(request, path, root.files[path], false, localOnly);
    check(Array.isArray(page?.video));
    for (const row of page.video) {
      if (row?.video_id !== id) continue;
      check(!selected, "Ambiguous video link.");
      selected = row;
    }
  }
  const source = Array.isArray(selected?.sources) ? selected.sources[0] : null;
  const movie = videoAsset(root, source, false);
  check(selected.size === undefined || selected.size === movie.size);
  const title = selected.title;
  if (typeof title === "string" && title.trim() && title.length <= 255 &&
      !/[\p{Cc}\p{Cf}]/u.test(title)) movie.name = title;
  movie.tracks = choices(selected, (row, caption) => {
    check(row.src !== movie.path);
    return videoAsset(root, row, caption);
  }, true);
  return movie;
}

function videoAsset(root, source, caption) {
  const path = source?.src;
  check(typeof path === "string" && path.length <= 255, "Video source unavailable.");
  const info = declaration(root.files_optional?.[path], caption ? MiB : Number.MAX_SAFE_INTEGER);
  check(!root.files?.[path] && (source.size === undefined || info.size === source.size));
  check(source.sha512 === undefined || source.sha512 === info.sha512);
  const name = assetName(path);
  const type = caption ? "text/vtt" : name && mediaType({name});
  if (caption) check(name && /\.vtt$/i.test(name) && (!source.type || source.type === type));
  else check(type?.startsWith("video/") && (!source.type || type === mediaType(source)), "Invalid video source.");
  return {name, type, size: info.size, sha512: info.sha512, path};
}

async function openPinnedAsset(root, link, request, signal, localOnly, onMedia) {
  const fixed = root.files?.[link.path];
  const info = declaration(fixed ?? root.files_optional?.[link.path], fixed ? 16 * MiB : Number.MAX_SAFE_INTEGER);
  check(info.sha512 === link.sha512, "The shared revision is unavailable.");
  const type = mediaType({name: link.filename});
  if (!fixed && (info.size > 16 * MiB || isHash(info.b3))) {
    const details = {name: link.filename, size: info.size, sha512: info.sha512, type};
    return publicReader(details, link, request, signal, localOnly, onMedia);
  }
  const transfer = monitor(onMedia, type, {size: info.size, path: link.path, request, signal});
  transfer?.begin(0);
  const bytes = await verified(request, link.path, info, true, localOnly);
  signal.throwIfAborted();
  const downloads = fixed ? [] : [{path: link.path, sha512: info.sha512}];
  return buffered(link.filename, bytes, signal, transfer, downloads);
}

async function manifest(link, request, localOnly) {
  const raw = await request("fileGet", { inner_path: "content.json", required: !localOnly, max_bytes: 32 * MiB });
  check(typeof raw === "string" && raw.length <= 32 * MiB, "Cannot reach the source Xite. Try again.");
  const root = JSON.parse(raw);
  check(root?.address === link.address);
  return root;
}

async function lockrFile(root, link, request, signal, localOnly) {
  const info = declaration(root.files?.[catalogPath], 8 * MiB);
  const catalog = await verified(request, catalogPath, info, false, localOnly);
  signal.throwIfAborted();
  check(catalog?.version === 1);
  const details = catalog.indexed === true
    ? await indexedFile(link.id, root.files_optional, request, signal, localOnly, catalog.pages)
    : selected(catalog, link.id);
  const target = details.layout ? publicPath(root, catalog.folders ?? [], details) : null;
  return {details, target, folders: catalog.folders ?? []};
}

// A thumbnail is always a separate optional object. Never enter the
// original file reader, even if the thumbnail is missing or malformed.
export async function openThumbnail(links, frame, href, signal) {
  const link = parseFile(links, href);
  check(link?.id, "Expected a Lockr file link.");
  const request = await access(link, frame, signal, false);
  const root = await manifest(link, request, false);
  const {details, target} = await lockrFile(root, link, request, signal, false);
  const info = details.thumbnail;
  check(info, "No public thumbnail is available.");
  const preview = objectPath(root, info.id);
  check(preview.path !== target?.path);
  await verifyPage(preview, info, request, false);
  const bytes = await verified(request, preview.path, info, true, false);
  signal.throwIfAborted();
  checkJpeg(bytes);
  return {blob: new Blob([bytes], {type: "image/jpeg"}), sha512: info.sha512};
}

// A passive local preview never requests missing bytes. A user choosing a
// quality or track on its card explicitly opts into that one file, under
// the original grant. Custom openLocal readers remain strictly local.
function linkedMedia(tracks, context) {
  const {root, folders, request, signal, localOnly} = context;
  async function open(details, stop, onMedia) {
    const active = stop ? AbortSignal.any([signal, stop]) : signal;
    active.throwIfAborted();
    const target = details.path ? {path: details.path} : publicPath(root, folders, details);
    async function call(...args) {
      active.throwIfAborted();
      const result = await request(...args);
      active.throwIfAborted();
      return result;
    }
    if (details.type === "text/vtt") {
      // Legacy sidecars can lack an EDX object ID. A single bounded read
      // works for both forms, and still checks the content against the pin.
      if (target.manifest) await verifyPage(target, details, call, localOnly);
      const bytes = await verified(call, target.path, details, true, localOnly);
      active.throwIfAborted();
      check(validateVtt(bytes), "Invalid WebVTT subtitles.");
      return bytes;
    }
    return publicReader(details, target, call, active, localOnly, onMedia);
  }
  const captions = tracks.captions.map(({label, lang, details}) => ({
    label, lang, read: stop => open(details, stop)
  }));
  const sources = tracks.sources.map(({label, details}) => ({
    label, type: details.type, size: details.size, open: (stop, onMedia) => open(details, stop, onMedia)
  }));
  return {captions, sources};
}

async function openManifest(link, request, signal, localOnly, onMedia, onDetails) {
  const root = await manifest(link, request, localOnly);
  if (link.path) return openPinnedAsset(root, link, request, signal, localOnly, onMedia);
  const {details, target, folders} = link.watch
    ? {details: await watchAsset(root, link.watch, request, localOnly)}
    : await lockrFile(root, link, request, signal, localOnly);
  const {tracks, ...file} = details;
  // A card can switch to Download without even looking up local chunks.
  if (onDetails?.(file) === false) return null;
  if (tracks) file.playback = linkedMedia(tracks, {root, folders, request, signal, localOnly: localOnly && !onMedia});
  if (link.watch || target) return publicReader(file, target ?? {path: file.path}, request, signal, localOnly, onMedia);
  return reader(file, root.files_optional, request, signal, localOnly, onMedia);
}
