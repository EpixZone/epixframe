import { xiteLinks } from './xite-links.js';

const loaded = new WeakMap();

function validateAddress(address) {
  if (!xiteLinks.validAddress(address)) throw new TypeError('Invalid prerequisite address');
}

export async function prerequisite(frame, address, download = false) {
  validateAddress(address);
  if (typeof download !== 'boolean') throw new TypeError('Expected a download flag');
  const result = await frame.cmd('xitePrerequisite', { address, download });
  if (result?.address !== address || !['missing', 'declined', 'downloading', 'ready'].includes(result.status)) {
    throw new Error('Invalid prerequisite status');
  }
  return result;
}

// Only the first request may open a confirmation. Subsequent requests check
// the same download, even if the node has to find a new peer.
export async function ensureXite(frame, address, signal) {
  signal?.throwIfAborted();
  let result = await prerequisite(frame, address, true);
  const deadline = Date.now() + 120000;
  while (result.status === 'downloading' && Date.now() < deadline) {
    signal?.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 1500));
    signal?.throwIfAborted();
    result = await prerequisite(frame, address);
  }
  signal?.throwIfAborted();
  if (result.status === 'declined') throw new Error('Prerequisite download declined.');
  if (result.status !== 'ready') throw new Error('The prerequisite is still unavailable. Retry when a peer is online.');
  return result;
}

export async function requireStartup(frame, signal) {
  const info = await frame.siteInfo();
  const list = info?.content?.prerequisites ?? [];
  if (!Array.isArray(list) || list.length > 8) throw new Error('Invalid prerequisites');
  for (const entry of list) {
    if (entry.required === true) await ensureXite(frame, entry.address, signal);
  }
}

function asset(url) {
  const match = typeof url === 'string' && url.length <= 410 &&
    /^epix:\/\/(epix1[a-z0-9]{38,58})\/([A-Za-z0-9_./-]+\.(js|css))\?sha512=([0-9a-f]{64})$/.exec(url);
  if (!match || !xiteLinks.validAddress(match[1]) || match[2].length > 256 ||
      match[2].split('/').some(segment => !segment || segment.startsWith('.'))) {
    throw new TypeError('Expected a pinned public asset');
  }
  return {address: match[1], type: match[3], digest: match[4]};
}

// The node checks the installed provider's signed export list and file hash.
// This read alone never initiates a download or grants access to a directory.
export async function sharedAsset(frame, url) {
  const {digest} = asset(url);
  const data = await frame.cmd('sharedAssetGet', {url});
  const limit = 2 * 1024 * 1024;
  if (typeof data !== 'string' || !data.length || data.length > Math.ceil(limit / 3) * 4) {
    throw new Error('Shared asset unavailable');
  }
  const bytes = Uint8Array.from(atob(data), c => c.codePointAt(0));
  if (bytes.length > limit) throw new Error('Shared asset exceeds 2 MiB');
  if (globalThis.crypto?.subtle) {
    const hash = await crypto.subtle.digest('SHA-512', bytes);
    const pin = Array.from(new Uint8Array(hash, 0, 32), byte => byte.toString(16).padStart(2, '0')).join('');
    if (pin !== digest) throw new Error('The installed library does not match its pinned revision.');
  }
  return bytes;
}

function runScript(bytes) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const src = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript'}));
    function finish(ok) {
      URL.revokeObjectURL(src);
      script.remove();
      if (ok) resolve();
      else reject(new Error('Could not start the shared library.'));
    }
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    script.src = src;
    document.head.append(script);
  });
}

// Only call with pins from the consumer's own signed code. A shared script
// executes in the caller's page, with the caller's authority.
export async function loadSharedScript(frame, url, signal) {
  const {type} = asset(url);
  if (type !== 'js') throw new TypeError('Expected a JavaScript asset');
  signal?.throwIfAborted();
  if (!loaded.has(frame)) loaded.set(frame, new Map());
  const scripts = loaded.get(frame);
  if (!scripts.has(url)) {
    const promise = sharedAsset(frame, url).then(bytes => {
      signal?.throwIfAborted();
      return runScript(bytes);
    });
    scripts.set(url, promise);
    promise.catch(() => scripts.delete(url));
  }
  await scripts.get(url);
  signal?.throwIfAborted();
}
