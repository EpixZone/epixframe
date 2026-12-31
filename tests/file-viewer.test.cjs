'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const test = require('node:test');
const {EpixFrame} = require('../dist/' + (process.env.EPIXFRAME_BUILD || 'epixframe.js'));
const {create} = require('../dist/epix-files.js');

const address = 'epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs';
const data = Buffer.from([42, 14, 25]);
const sha512 = createHash('sha512').update(data).digest('hex').slice(0, 64);
const make = path => 'epix://' + address + '/' + path + '?sha512=' + sha512;
const slot = make('data/users/abc.epix/cover.png');
const path = 'gallery/travel/cover.png';
const asset = make(path);
const zipPath = 'gallery/travel/photos.ZIP';
const zip = make(zipPath);

// An independent client with no DOM, profile helper, global Page or wallet.
function fixture(grant = 'ok') {
  const calls = [];
  const info = {size: data.length, sha512};
  const root = {address, files_optional: {[path]: info}};
  const frame = Object.create(EpixFrame.prototype);
  frame.cmd = async (command, params) => {
    calls.push([command, params]);
    if (command === 'corsPermission') return grant;
    if (command === 'publicFileGet') return data.toString('base64');
    if (command === 'fileNeed') return 'ok';
    if (command === 'fileGet' && params.inner_path.endsWith('/content.json')) return JSON.stringify(root);
    if (command === 'fileGet') return data.toString('base64');
    assert.fail(command);
  };
  return {files: create({frame, links: EpixFrame.links}), calls, info, root};
}

test('a third-party Xite converts pinned files without a profile helper or network traffic', () => {
  const {files, calls} = fixture();
  assert.equal(files.reference(address, path, sha512), asset);
  assert.equal(files.reference(address, '../cover.png', sha512), null);
  for (const ref of [slot, asset, zip, make('data/users/abc.epix/photos.zip'), make('sample.mp3'), make('clips/file.webm'), make('report.pdf'),
    'epix://' + address + '/?file=' + 'b'.repeat(32)]) {
    assert.equal(files.portableText(ref.replace('epix://', 'http://localhost:8192/')), ref);
    assert.equal(files.accepts(ref), true);
    assert.equal(files.isPicture(ref), false);
  }
  for (const ref of ['a.svg', 'a.html', 'a.zip.html', 'a.zip.exe', '.hidden/a.jpg', 'a/../b.jpg', 'a/%2fb.jpg', 'a//b.mp3',
    'data/users/alice.epix/nested/file.pdf', 'data/users/guest/image.png']) {
    assert.equal(files.accepts(make(ref)), false);
  }
  assert.deepEqual(calls, []);
});

test('no manifest or file is read after a denial or cancellation', async () => {
  for (const url of [slot, asset, zip]) {
    const denied = fixture('denied');
    await assert.rejects(denied.files.open(url), /not granted/);
    assert.deepEqual(denied.calls, [['corsPermission', [address]]]);
    const waiting = fixture();
    const controller = new AbortController();
    const result = waiting.files.open(url, controller.signal);
    controller.abort();
    await assert.rejects(result, {name: 'AbortError'});
    assert.deepEqual(waiting.calls, [['corsPermission', [address]]]);
  }
});

test('non-profile signed slots use the node API with the complete revision after permission', async () => {
  const {files, calls} = fixture();
  const controller = new AbortController();
  const reader = await files.open(slot, controller.signal);
  assert.deepEqual(calls, [['corsPermission', [address]], ['publicFileGet', {url: slot}]]);
  assert.equal(reader.type, 'image/png');
  assert.deepEqual(reader.downloads, [{path: 'data/users/abc.epix/cover.png', sha512}]);
  assert.deepEqual([...await reader.read(1, 3)], [14, 25]);
  await assert.rejects(reader.read(0, 4), /range/);
  controller.abort();
  await assert.rejects(reader.read(0, 1), {name: 'AbortError'});
});

test('pinned Xite files require the exact manifest entry, revision, length and bytes', async () => {
  const {files, calls} = fixture();
  const reader = await files.open(asset);
  assert.equal(reader.name, 'cover.png');
  assert.deepEqual(reader.downloads, [{path, sha512}]);
  assert.deepEqual([...await reader.read(0, 3)], [...data]);
  const prefix = 'cors-' + address + '/';
  assert.deepEqual(calls.slice(1).map(([, p]) => p.inner_path), [prefix + 'content.json', prefix + path, prefix + path]);
  assert.equal(calls[3][1].max_bytes, data.length);
  for (const wrong of [{sha512: 'a'.repeat(64)}, {size: Number.MAX_SAFE_INTEGER + 1}]) {
    const changed = fixture();
    Object.assign(changed.info, wrong);
    await assert.rejects(changed.files.open(asset));
    assert.equal(changed.calls.length, 2);
  }
  const forged = fixture();
  forged.info.sha512 = 'f'.repeat(64);
  await assert.rejects(forged.files.open(asset.replace(sha512, forged.info.sha512)), /incomplete/);
});

test('ZIP downloads require the signed revision and retain the exact optional path', async () => {
  const {files, info, root} = fixture();
  root.files_optional[zipPath] = info;
  const file = await files.open(zip);
  assert.equal(file.type, 'application/zip');
  assert.deepEqual(file.downloads, [{path: zipPath, sha512}]);
  assert.deepEqual([...await file.read(0, data.length)], [...data]);
  await assert.rejects(files.open(zip.replace(sha512, 'a'.repeat(64))), /revision/);
  // Required files still use the bounded whole-file reader.
  delete root.files_optional[zipPath];
  root.files = {[zipPath]: info};
  info.size = 16 * 1024 * 1024 + 1;
  await assert.rejects(files.open(zip), /invalid/);
});

function localFixture(permissions = ['Cors:' + address]) {
  const calls = [];
  const frame = Object.create(EpixFrame.prototype);
  const root = {address, files: {[path]: {size: data.length, sha512}}};
  const storage = new Map([[path, data.toString('base64')]]);
  frame.cmd = async (command, params) => {
    calls.push([command, params]);
    if (command === 'siteInfo') return {settings: {permissions}};
    if (command === 'publicFileGetLocal') return storage.get(params.url);
    if (command === 'dirList') return storage.get(params.inner_path);
    assert.equal(command, 'fileGet');
    assert.equal(params.required, false);
    const name = params.inner_path.substring(('cors-' + address + '/').length);
    return name === 'content.json' ? JSON.stringify(root) : storage.get(name);
  };
  return {calls, root, storage, files: create({frame, links: EpixFrame.links})};
}

test('local previews require the existing grant and recheck it on every open', async () => {
  const permissions = ['Cors:' + address + 'extra'];
  const {calls, files, storage} = localFixture(permissions);
  await assert.rejects(files.openLocal(asset), /grant/);
  assert.deepEqual(calls.map(([name]) => name), ['siteInfo']);
  permissions.push('Cors:' + address);
  const file = await files.openLocal(asset);
  assert.deepEqual(file.downloads, [], 'required files are never submitted for removal');
  assert.deepEqual([...await file.read(0, 3)], [...data]);
  assert.deepEqual(calls.map(([name]) => name), ['siteInfo', 'siteInfo', 'fileGet', 'fileGet']);
  storage.set(path, 'AAAA');
  await assert.rejects(files.openLocal(asset), /incomplete/);
  storage.delete(path);
  await assert.rejects(files.openLocal(asset), /arrived/);
  permissions.length = 0;
  await assert.rejects(files.openLocal(asset), /grant/);
});

test('a missing local ZIP never triggers a download or a new grant', async () => {
  const {calls, root, files} = localFixture();
  root.files_optional = {[zipPath]: {size: data.length, sha512}};
  await assert.rejects(files.openLocal(zip), /not arrived/);
  assert.deepEqual(calls.map(([cmd]) => cmd), ['siteInfo', 'fileGet', 'fileGet']);
});

test('local slot reads never fall back to a network-capable command', async () => {
  const {calls, files, storage} = localFixture();
  await assert.rejects(files.openLocal(slot), /unavailable/);
  storage.set(slot, data.toString('base64'));
  assert.equal((await files.openLocal(slot)).size, data.length);
  assert.deepEqual(calls.map(([name]) => name),
    ['siteInfo', 'publicFileGetLocal', 'siteInfo', 'publicFileGetLocal']);
});

test('local Lockr ranges require every chunk and still verify bytes after the presence check', async () => {
  const {files, root, storage} = localFixture();
  const id = 'a'.repeat(32);
  const ref = 'epix://' + address + '/?file=' + id;
  const dir = 'data/objects/' + id;
  const key = 'cors-' + address + '/' + dir;
  const size = 1024 * 1024;
  const catalog = JSON.stringify({version: 1, files: [{id, size: size + 3, name: 'sample.mp3'}]});
  storage.set('data/catalog.json', catalog);
  root.files['data/catalog.json'] = {
    size: catalog.length, sha512: createHash('sha512').update(catalog).digest('hex').slice(0, 64)
  };
  root.files_optional = {
    [dir + '/0.bin']: {size, sha512},
    [dir + '/1.bin']: {size: 3, sha512}
  };
  const entries = [{name: '0.bin', is_dir: false, size}];
  storage.set(key, entries);
  await assert.rejects(files.openLocal(ref), /not fully/);
  entries.push({name: '1.bin', is_dir: false, size: 3});
  storage.set(dir + '/1.bin', data.toString('base64'));
  const file = await files.openLocal(ref);
  assert.deepEqual(file.downloads, [
    {path: dir + '/0.bin', sha512},
    {path: dir + '/1.bin', sha512}
  ]);
  assert.deepEqual([...await file.read(size, size + 3)], [...data]);
  storage.set(dir + '/1.bin', 'AAAA');
  await assert.rejects((await files.openLocal(ref)).read(size, size + 3), /incomplete/);
});

test('a public Lockr file can be in a second folder beyond the first 4,096 catalog rows', async () => {
  const {files, calls, root, storage} = localFixture();
  const folders = ['Photos', 'Trips'].map((name, i) => ({id: String(i + 8).repeat(32), name, parent: null}));
  const rows = Array.from({length: 4097}, (_, i) => ({
    id: i.toString(16).padStart(32, '0'), name: i + '.png', type: 'image/png', size: data.length,
    created: 1700000000000, folder: folders[i < 4096 ? 0 : 1].id
  }));
  const target = rows.at(-1);
  const ref = 'epix://' + address + '/?file=' + target.id;
  const dir = 'data/objects/' + target.id;
  const chunk = dir + '/0.bin';
  root.files_optional = {[chunk]: {size: data.length, sha512}};
  storage.set('cors-' + address + '/' + dir, [{name: '0.bin', size: data.length, is_dir: false}]);
  storage.set(chunk, data.toString('base64'));

  function catalog(entries) {
    const raw = JSON.stringify({version: 1, folders, files: entries});
    storage.set('data/catalog.json', raw);
    root.files['data/catalog.json'] = {
      size: Buffer.byteLength(raw), sha512: createHash('sha512').update(raw).digest('hex').slice(0, 64)
    };
  }
  catalog(rows);
  const file = await files.openLocal(ref);
  assert.equal(file.name, target.name);
  assert.deepEqual([...await file.read(0, data.length)], [...data]);
  calls.length = 0;
  catalog([...rows, {...target, folder: folders[0].id}]);
  await assert.rejects(files.openLocal(ref), /no longer available/);
  catalog([...rows.slice(0, -1), {...target, envelope: {}}]);
  await assert.rejects(files.openLocal(ref), /encrypted/);
  catalog([target, ...Array(100_000).fill(null)]);
  await assert.rejects(files.openLocal(ref), /invalid/);
  root.files['data/catalog.json'].size = 8 * 1024 * 1024 + 1;
  await assert.rejects(files.openLocal(ref), /invalid/);
  assert.ok(!calls.some(([command]) => command === 'dirList'));
});

function indexedFixture(onRead) {
  const id = 'ab' + 'c'.repeat(30);
  const token = 'd'.repeat(32);
  const ref = 'epix://' + address + '/?file=' + id;
  const prefix = 'cors-' + address + '/';
  const catalog = 'data/catalog.json';
  const lookup = 'data/lookup/ab.json';
  const folder = 'data/folders/' + token + '.json';
  const dir = 'data/objects/' + id;
  const chunk = dir + '/0.bin';
  const entry = {id, size: data.length, name: 'mountain.png'};
  const root = {address, files: {}, files_optional: {[chunk]: {size: data.length, sha512}}};
  const storage = new Map([[chunk, data.toString('base64')]]);
  function declare(path, value) {
    const raw = JSON.stringify({version: 1, ...value});
    storage.set(path, raw);
    const section = path === catalog ? root.files : root.files_optional;
    section[path] = {size: Buffer.byteLength(raw), sha512: createHash('sha512').update(raw).digest('hex').slice(0, 64)};
  }
  declare(catalog, {indexed: true});
  declare(lookup, {locations: {[id]: token}});
  declare(folder, {files: [entry]});
  const calls = [];
  const frame = Object.create(EpixFrame.prototype);
  frame.cmd = async (command, params) => {
    if (command === 'siteInfo') return {settings: {permissions: ['Cors:' + address]}};
    if (command === 'corsPermission') return 'ok';
    assert.ok(params.inner_path.startsWith(prefix));
    const path = params.inner_path.slice(prefix.length);
    calls.push([command, path]);
    if (command === 'dirList') return [{name: '0.bin', is_dir: false, size: data.length}];
    if (path === 'content.json') return JSON.stringify(root);
    assert.equal(params.max_bytes, (root.files[path] || root.files_optional[path]).size);
    if (command === 'fileNeed') return 'ok';
    assert.equal(command, 'fileGet');
    assert.equal(params.required, false);
    onRead?.(path);
    return storage.get(path);
  };
  return {files: create({frame, links: EpixFrame.links}), ref, calls, entry, catalog, lookup, folder, token,
    dir, chunk, declare, root, storage, frame};
}

function namedFixture({name = 'Day 1.png', size = data.length, top = false, object} = {}) {
  const source = indexedFixture();
  const {root, chunk, entry, frame, declare, catalog, folder, calls} = source;
  const album = {id: 'e'.repeat(32), parent: null, name: 'Photos'};
  const child = {id: 'f'.repeat(32), parent: album.id, name: 'Été'};
  const folders = top ? [] : [child, album];
  Object.assign(entry, {layout: object ? 4 : 3, object, folder: top ? null : child.id, name, size, sha512});
  declare(catalog, {indexed: true, folders, pages: [source.token]});
  declare(folder, {files: [entry]});
  delete root.files_optional[chunk];
  const dir = object ? 'data/public/objects/' + object.slice(0, 2) + '/' : top ? 'data/public/' : 'data/public/Photos/Été/';
  const filename = object ? object + '.bin' : name;
  const path = dir + filename;
  const manifest = dir + 'content.json';
  root.includes = {};
  function pin(inner_path, files_optional, extra = {}) {
    const raw = JSON.stringify({address, inner_path, files: {}, files_optional, ...extra});
    source.storage.set(inner_path, raw);
    const page_sha512 = createHash('sha512').update(raw).digest('hex').slice(0, 64);
    root.includes[inner_path] = {optional_page: true, includes_allowed: false, files_allowed: '^$', page_sha512};
  }
  pin(manifest, {[filename]: {size, sha512}});
  const info = {inner_path: path, size, sha512, is_downloaded: false};
  const ranges = [];
  const cmd = frame.cmd;
  frame.cmd = async (command, args) => {
    const prefix = 'cors-' + address + '/';
    if (![prefix + manifest, prefix + path].includes(args?.inner_path)) return cmd(command, args);
    calls.push([command, args.inner_path.slice(prefix.length)]);
    if (command === 'fileNeed') return 'ok';
    if (command === 'fileGet') {
      assert.equal(args.inner_path, prefix + manifest);
      assert.equal(args.required, false);
      assert.equal(args.max_bytes, 8 * 1024 * 1024);
      return source.storage.get(manifest);
    }
    assert.equal(args.inner_path, prefix + path);
    if (command === 'optionalFileInfo') return info;
    assert.equal(command, 'fileReadRange');
    ranges.push(args);
    return data.subarray(0, args.length).toString('base64');
  };
  return {...source, path, manifest, info, folders, ranges, pin};
}

test('named media fetches only the selected signed page and pins the exact requested range', async () => {
  const size = 256 * 1024 * 1024;
  const f = namedFixture({name: 'Day 1.webm', size});
  const controller = new AbortController();
  const file = await f.files.open(f.ref, controller.signal);
  assert.deepEqual(f.calls.slice(-3), [['fileNeed', f.manifest], ['fileGet', f.manifest], ['optionalFileInfo', f.path]]);
  assert.deepEqual(file.downloads, [{path: f.path, sha512}]);
  f.info.sha512 = '1'.repeat(64);
  assert.deepEqual([...await file.read(size - 3, size)], [...data]);
  assert.deepEqual(f.ranges, [{inner_path: 'cors-' + address + '/' + f.path, offset: size - 3,
    length: 3, sha512, local_only: false, mirror: true}]);
  assert.ok(!f.calls.some(([cmd, path]) => cmd === 'fileNeed' && path === f.path));
  for (const [start, end] of [[0, 0], [-1, 2], [1, size + 1], [1, 2.5], [0, 1048577]]) {
    await assert.rejects(file.read(start, end), /Invalid byte range/);
  }
  controller.abort();
  await assert.rejects(file.read(0, 1), {name: 'AbortError'});
  assert.equal(f.ranges.length, 1);
});

test('passive named previews require a local copy and never fetch a page or any missing range', async () => {
  const f = namedFixture({top: true});
  await assert.rejects(f.files.openLocal(f.ref), /not fully/);
  f.info.is_downloaded = true;
  const file = await f.files.openLocal(f.ref);
  assert.deepEqual([...await file.read(0, data.length)], [...data]);
  assert.equal(f.ranges[0].local_only, true);
  assert.ok(!Object.hasOwn(f.ranges[0], 'mirror'));
  assert.equal(f.ranges[0].inner_path, 'cors-' + address + '/data/public/Day 1.png');
  f.frame.cmd = async () => null;
  await assert.rejects(file.read(0, 1), /unavailable/);
  assert.ok(!f.calls.some(([cmd]) => cmd === 'fileNeed'));
});

test('only the selected folder and its direct signed page are consulted in a multi-page Lockr', async () => {
  const f = namedFixture();
  const other = 'a'.repeat(32);
  const unrelated = 'data/public/Photos/content.json';
  f.pin(unrelated, {[f.entry.name]: {size: 1, sha512: '0'.repeat(64)}});
  f.declare('data/folders/' + other + '.json', {files: []});
  f.declare(f.catalog, {indexed: true, folders: f.folders, pages: [other, f.token]});
  await f.files.open(f.ref);
  assert.deepEqual(f.calls.filter(([cmd]) => cmd === 'fileNeed').map(([, path]) => path),
    [f.catalog, f.lookup, f.folder, f.manifest]);
  f.declare(f.catalog, {indexed: true, folders: f.folders, pages: [other]});
  await assert.rejects(f.files.open(f.ref), /invalid/);
  assert.equal(f.calls.at(-1)[1], f.lookup);
});

test('stale or absent cached pages never start a passive preview or a network request', async () => {
  const f = namedFixture();
  f.info.is_downloaded = true;
  f.storage.set(f.manifest, f.storage.get(f.manifest) + ' ');
  await assert.rejects(f.files.openLocal(f.ref), /changed/);
  f.storage.delete(f.manifest);
  await assert.rejects(f.files.openLocal(f.ref), /unavailable/);
  assert.ok(f.calls.every(([cmd]) => cmd === 'fileGet'));
});

test('a named file requires the exact parent pin and a matching direct child declaration', async () => {
  const f = namedFixture();
  const declaration = {[f.entry.name]: {size: f.entry.size, sha512}};
  for (const page_sha512 of [undefined, 'short', 'a'.repeat(64)]) {
    f.root.includes[f.manifest].page_sha512 = page_sha512;
    await assert.rejects(f.files.open(f.ref), /invalid|changed/);
  }
  for (const patch of [{address: 'elsewhere'}, {inner_path: 'data/public/content.json'}, {files_optional: {}},
    {files_optional: {[f.entry.name]: {size: f.entry.size, sha512: 'a'.repeat(64)}}}]) {
    f.pin(f.manifest, declaration, patch);
    await assert.rejects(f.files.open(f.ref), /invalid/);
  }
  assert.ok(!f.calls.some(([cmd]) => cmd === 'optionalFileInfo' || cmd === 'fileReadRange'));
});

test('an explicit ZIP download asks for the named file once and reads locally with its pinned digest', async () => {
  const f = namedFixture({name: 'notes.zip'});
  const file = await f.files.open(f.ref);
  await file.materialize();
  await file.materialize();
  assert.deepEqual([...await file.read(0, data.length)], [...data]);
  assert.equal(f.ranges[0].local_only, true);
  assert.ok(!Object.hasOwn(f.ranges[0], 'mirror'));
  assert.deepEqual(f.calls.slice(-2), [['fileNeed', f.path], ['fileReadRange', f.path]]);
  f.frame.cmd = async () => 'AAAA';
  await assert.rejects(file.read(0, data.length), /changed/);
});

test('named files reject unsafe segments, invalid folder chains and paths supplied by the entry', async () => {
  for (const name of ['.hidden.png', 'CON.png', 'a/b.png', 'a\\b.png', 'evil:stream.png', 'a'.repeat(252) + '.png']) {
    const f = namedFixture({name});
    await assert.rejects(f.files.open(f.ref), /invalid/);
    assert.equal(f.calls.at(-1)[1], f.folder);
  }
  const f = namedFixture();
  for (const patch of [{layout: 2}, {layout: '3'}, {path: '/data/index.html'}, {folder: 'bad'},
    {sha512: 'short'}, {sha512: undefined}, {object: f.entry.id}, {name: 'payload.js', type: 'image/png'}]) {
    f.declare(f.folder, {files: [{...f.entry, ...patch}]});
    await assert.rejects(f.files.open(f.ref), /invalid/);
  }
  f.declare(f.folder, {files: [f.entry]});
  const [child, album] = f.folders;
  for (const folder of [{name: 'CONTENT.JSON'}, {name: '.git'}, {name: '..'}, {parent: child.id}]) {
    f.declare(f.catalog, {indexed: true, folders: [child, {...album, ...folder}]});
    await assert.rejects(f.files.open(f.ref), /invalid/);
  }
  assert.ok(!f.calls.some(([cmd]) => cmd === 'optionalFileInfo'));
});

test('named files require the exact delegated page, path and size', async () => {
  const f = namedFixture();
  f.root.includes[f.manifest].optional_page = false;
  await assert.rejects(f.files.open(f.ref), /invalid/);
  assert.equal(f.calls.at(-1)[1], f.folder);
  f.root.includes[f.manifest].optional_page = true;
  f.info.inner_path = 'elsewhere';
  await assert.rejects(f.files.open(f.ref), /invalid/);
  f.info.inner_path = f.path;
  f.info.sha512 = '2'.repeat(64);
  await assert.rejects(f.files.open(f.ref), /changed/);
  f.info.sha512 = sha512;
  f.info.size++;
  await assert.rejects(f.files.open(f.ref), /invalid/);
  assert.equal(f.ranges.length, 0);
});

test('an indexed Lockr link reads one lookup and one folder before streaming its object', async () => {
  const {files, ref, calls, catalog, lookup, folder, chunk} = indexedFixture();
  const file = await files.open(ref);
  const fetch = path => [['fileNeed', path], ['fileGet', path]];
  assert.deepEqual(calls, [['fileGet', 'content.json'], ...fetch(catalog), ...fetch(lookup), ...fetch(folder)]);
  assert.equal(file.name, 'mountain.png');
  assert.deepEqual([...await file.read(0, data.length)], [...data]);
  assert.deepEqual(calls.slice(-2), fetch(chunk));
  assert.deepEqual(file.downloads, [{path: chunk, sha512}]);
});

test('local indexed previews never fetch missing metadata or look in another folder', async () => {
  const {files, ref, calls, catalog, lookup, folder, dir, storage} = indexedFixture();
  await files.openLocal(ref);
  assert.deepEqual(calls, [['fileGet', 'content.json'], ['fileGet', catalog], ['fileGet', lookup],
    ['fileGet', folder], ['dirList', dir]]);
  storage.delete(folder);
  await assert.rejects(files.openLocal(ref), /not arrived/);
  assert.ok(calls.every(([command]) => command !== 'fileNeed'));
});

test('indexed links require the signed page bytes, a safe pointer and a unique public file', async () => {
  for (const part of ['lookup', 'folder']) {
    const fixture = indexedFixture();
    const page = fixture[part];
    const {files, ref, storage, root} = fixture;
    const raw = storage.get(page);
    storage.set(page, raw.replace('1', '2'));
    await assert.rejects(files.open(ref), /incomplete/);
    root.files_optional[page].size = 8 * 1024 * 1024 + 1;
    await assert.rejects(files.open(ref), /invalid/);
    delete root.files_optional[page];
    await assert.rejects(files.open(ref), /invalid/);
  }
  const {files, ref, calls, entry, catalog, lookup, folder, declare} = indexedFixture();
  declare(catalog, {indexed: true, files: [entry]});
  for (const token of [undefined, '../other', 'A'.repeat(32), 'a'.repeat(31)]) {
    declare(lookup, {locations: {[entry.id]: token}});
    await assert.rejects(files.open(ref), /invalid|no longer available/);
    assert.equal(calls.at(-1)[1], lookup);
  }
  declare(lookup, {locations: {[entry.id]: 'd'.repeat(32)}});
  for (const rows of [[entry, entry], [{...entry, sealed: true}], [entry, ...Array(4096).fill(null)]]) {
    declare(folder, {files: rows});
    await assert.rejects(files.open(ref), /invalid|encrypted|no longer available/);
  }
});

test('cancelling an indexed preview during lookup stops before the folder request', async () => {
  const controller = new AbortController();
  const {files, ref, calls, lookup} = indexedFixture(path => {
    if (path === lookup) controller.abort();
  });
  await assert.rejects(files.open(ref, controller.signal), {name: 'AbortError'});
  assert.equal(calls.at(-1)[1], lookup);
});

test('public Lockr ZIPs use the verified catalog and read bytes only on demand', async () => {
  const {files, calls, root, storage} = localFixture();
  const id = 'c'.repeat(32);
  const ref = 'epix://' + address + '/?file=' + id;
  const dir = 'data/objects/' + id;
  const chunk = dir + '/0.bin';
  const size = data.length;
  storage.set('cors-' + address + '/' + dir, [{name: '0.bin', size, is_dir: false}]);
  storage.set(chunk, data.toString('base64'));
  root.files_optional = {[chunk]: {size, sha512}};
  function catalog(entry) {
    const text = JSON.stringify({version: 1, files: [{id, size, name: 'photos.zip', ...entry}]});
    storage.set('data/catalog.json', text);
    root.files['data/catalog.json'] = {
      size: text.length, sha512: createHash('sha512').update(text).digest('hex').slice(0, 64)
    };
  }
  for (const type of ['application/octet-stream', 'application/zip', 'application/x-zip-compressed']) {
    catalog({type});
    calls.length = 0;
    const file = await files.openLocal(ref);
    assert.equal(file.type, 'application/zip');
    assert.deepEqual(calls.map(([cmd]) => cmd), ['siteInfo', 'fileGet', 'fileGet', 'dirList']);
    assert.deepEqual([...await file.read(0, size)], [...data]);
    assert.equal(calls.at(-1)[1].inner_path, 'cors-' + address + '/' + chunk);
  }
  catalog({type: 'image/png'});
  await assert.rejects(files.openLocal(ref), /No inline preview/);
  catalog({sealed: true});
  await assert.rejects(files.openLocal(ref), /encrypted/);
});

test('nearby cards share a pending grant check without caching a decision', async () => {
  const permissions = ['Cors:' + address];
  const {calls, files} = localFixture(permissions);
  await Promise.all([files.openLocal(asset), files.openLocal(asset)]);
  assert.equal(calls.filter(([cmd]) => cmd === 'siteInfo').length, 1);
  permissions.length = 0;
  await assert.rejects(files.openLocal(asset), /grant/);
});

test('large public files use one signed child, exact safe offsets and a single cleanup path', async () => {
  for (const object of [undefined, 'de' + 'f'.repeat(30)]) {
    const size = 2 ** 40 + 7;
    const f = namedFixture({name: 'Camera.m4v', size, object});
    const file = await f.files.open(f.ref);
    assert.equal(file.type, 'video/mp4');
    assert.equal(file.size, size);
    assert.deepEqual(file.downloads, [{path: f.path, sha512}]);
    assert.deepEqual([...await file.read(size - 3, size)], [...data]);
    assert.equal(f.ranges[0].offset, size - 3);
    assert.equal(f.ranges[0].length, 3);
    assert.equal(f.ranges[0].mirror, true);
    assert.equal(f.calls.filter(([cmd]) => cmd === 'dirList').length, 0);
    if (object) {
      assert.equal(f.path, 'data/public/objects/de/' + object + '.bin');
      for (const patch of [{envelope: {}}, {sealed: ''}, {object: '../../foreign'}, {path: f.path}]) {
        f.declare(f.folder, {files: [{...f.entry, ...patch}]});
        await assert.rejects(f.files.open(f.ref), /invalid|encrypted/);
      }
    }
  }
});

function watchFixture({src = 'video/sunset.m4v', type = 'video/mp4', size = 2 ** 35 + 3, grant = 'ok'} = {}) {
  const watch = 'epix://' + address + '/?Watch/film-1';
  const category = 'data/catalog/popular.json';
  const movie = {video_id: 'film-1', title: 'Sunset', sources: [{src, type}], size};
  const root = {address, files: {}, files_optional: {[src]: {size, sha512, b3: 'f'.repeat(64)}}};
  const storage = new Map(), calls = [];
  const info = {inner_path: src, sha512, size, is_downloaded: false};
  function declare(file, rows) {
    const body = JSON.stringify({video: rows});
    storage.set(file, body);
    root.files[file] = {size: Buffer.byteLength(body), sha512: createHash('sha512').update(body).digest('hex').slice(0, 64)};
  }
  declare(category, [movie]);
  const frame = Object.create(EpixFrame.prototype);
  frame.cmd = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'siteInfo') return {settings:{permissions:['Cors:' + address]}};
    if (cmd === 'corsPermission') return grant;
    const prefix = 'cors-' + address + '/';
    assert.ok(args.inner_path.startsWith(prefix));
    const path = args.inner_path.slice(prefix.length);
    if (cmd === 'fileGet') return path === 'content.json' ? JSON.stringify(root) : storage.get(path);
    if (cmd === 'fileNeed') {assert.ok(storage.has(path));return 'ok';}
    assert.equal(path, src);
    if (cmd === 'optionalFileInfo') return info;
    assert.equal(cmd, 'fileReadRange');
    assert.equal(args.sha512, sha512);
    return data.toString('base64');
  };
  return {files:create({frame,links:EpixFrame.links}), calls, info, watch, category, root, storage, declare, movie, src};
}

test('Watch URLs and pinned optional Xite assets resolve signed snapshots and seek beyond 4 GiB', async () => {
  const f = watchFixture();
  const {files, watch, info, src} = f;
  const web = watch.replace('epix://', 'http://127.0.0.1:42222/');
  assert.equal(files.portableText(web), watch);
  assert.equal(files.portablePaste('', 0, 0, web), watch);
  assert.equal(EpixFrame.links.toLocal(watch, 'http://localhost:42231'), web.replace('127.0.0.1:42222', 'localhost:42231'));
  for (const invalid of [watch + '&next=1', watch + '/x', watch + '#comment', watch.replace('film-1', '..')]) {
    assert.equal(files.accepts(invalid), false);
  }
  assert.deepEqual(f.calls, []);
  for (const href of [watch, make(src)]) {
    f.calls.length = 0;
    const reader = await files.open(href);
    assert.equal(reader.name, href === watch ? 'Sunset' : 'sunset.m4v');
    assert.equal(reader.type, 'video/mp4');
    assert.deepEqual(reader.downloads, [{path:src, sha512}]);
    assert.equal(f.calls.filter(([cmd]) => cmd === 'fileReadRange').length, 0);
    assert.deepEqual([...await reader.read(info.size - 3, info.size)], [...data]);
    assert.deepEqual(f.calls.at(-1), ['fileReadRange', {inner_path:'cors-' + address + '/' + src,
      offset:info.size - 3, length:3, local_only:false, sha512}]);
  }
  info.sha512 = '0'.repeat(64);
  await assert.rejects(files.open(watch), /changed/);
  await assert.rejects(files.open(make(src)), /changed/);
});

test('a Watch link needs consent and never requests missing bytes from a passive preview', async () => {
  const denied = watchFixture({grant:'denied'});
  await assert.rejects(denied.files.open(denied.watch), /not granted/);
  assert.deepEqual(denied.calls.map(([cmd]) => cmd), ['corsPermission']);
  const f = watchFixture();
  await assert.rejects(f.files.openLocal(f.watch), /not fully/);
  f.info.is_downloaded = true;
  const reader = await f.files.openLocal(f.watch);
  await reader.read(0, 3);
  assert.equal(f.calls.at(-1)[1].local_only, true);
  assert.ok(f.calls.every(([cmd, params]) => cmd !== 'fileNeed' && cmd !== 'corsPermission' && !params?.required));
});

test('Watch rejects stale, ambiguous, oversized or unsafe catalogs before taking a media range', async () => {
  for (const change of [
    f => f.declare('data/catalog/duplicate.json', [f.movie]),
    f => f.storage.set(f.category, f.storage.get(f.category).replace('Sunset', 'Sunlit')),
    f => { f.root.files[f.category].size = 8 * 1024 * 1024 + 1; },
    f => { f.root.files_optional[f.src].size++; },
    f => { delete f.root.files_optional[f.src]; },
    f => { for (let i = 0; i < 64; i++) f.declare('data/catalog/' + i + '.json', []); }
  ]) {
    const f = watchFixture();
    change(f);
    await assert.rejects(f.files.open(f.watch));
    assert.ok(!f.calls.some(([cmd]) => cmd === 'optionalFileInfo' || cmd === 'fileReadRange'));
  }
  for (const src of ['data/users/a.epix/file.mp4', 'video/../movie.mp4', 'https://outside.test/film.mp4',
    'merged-Other/foreign/file.mp4', 'cors-foreign/video.mp4', 'page.html', 'archive.zip', 'video/media.webm']) {
    const f = watchFixture({src});
    await assert.rejects(f.files.open(f.watch), /Invalid video/);
    assert.ok(!f.calls.some(([cmd]) => cmd === 'optionalFileInfo' || cmd === 'fileReadRange'));
  }
});

test('password shares navigate to Lockr and never turn into inline read requests', () => {
  const {files, calls} = fixture();
  const path = address + '/?file=' + 'a'.repeat(32) + '&share=v1.' + 'A'.repeat(118);
  const ref = 'epix://' + path;
  const local = 'http://localhost:42222/' + path;
  assert.equal(files.portableText(local), ref);
  assert.equal(files.portablePaste('', 0, 0, local), ref);
  assert.equal(files.parse(ref), null);
  assert.equal(files.accepts(ref), false);
  assert.equal(files.acceptsLink(ref), true);
  for (const invalid of [local.slice(0, -1), local + '&auth=test', local + '#extra']) {
    assert.equal(files.portableText(invalid), invalid);
  }
  assert.deepEqual(calls, []);
});

// A 2 × 1 canvas JPEG with the encoder's APP markers removed.
const jpeg = Buffer.from(
  '/9j/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/' +
  '2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/' +
  'wAARCAABAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAA' +
  'AAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z', 'base64');

function thumbnailFixture(options, bytes = jpeg) {
  const f = namedFixture(options);
  const id = '42' + 'a'.repeat(30);
  const info = {id, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('hex').slice(0, 64)};
  const directory = 'data/public/objects/42/';
  const filename = id + '.bin';
  const page = directory + 'content.json';
  const preview = directory + filename;
  function update(changes) {
    Object.assign(f.entry, changes);
    f.declare(f.folder, {files: [f.entry]});
  }
  update({thumbnail: info});
  f.pin(page, {[filename]: {size: info.size, sha512: info.sha512}});
  f.storage.set(preview, bytes.toString('base64'));
  const cmd = f.frame.cmd;
  f.frame.cmd = async (command, args) => {
    const path = args?.inner_path?.slice(('cors-' + address + '/').length);
    if (path !== preview && path !== page) return cmd(command, args);
    f.calls.push([command, path]);
    if (path === preview) assert.equal(args.max_bytes, bytes.length);
    if (command === 'fileNeed') return 'ok';
    assert.equal(command, 'fileGet');
    assert.equal(args.required, false);
    if (path === preview) assert.equal(args.format, 'base64');
    return f.storage.get(path);
  };
  return {...f, update, thumbnail: info, preview, page, filename};
}

test('normal local and explicit opens never request thumbnail bytes or the thumbnail page', async () => {
  const f = thumbnailFixture();
  f.info.is_downloaded = true;
  for (const open of [f.files.openLocal, f.files.open]) {
    const file = await open(f.ref);
    assert.deepEqual([...await file.read(0, data.length)], [...data]);
  }
  assert.ok(!f.calls.some(([, path]) => path === f.preview || path === f.page));
});

test('requested thumbnails fetch one pinned optional JPEG, never any part of the original', async () => {
  for (const layout of [3, 4, 1]) {
    const f = thumbnailFixture(layout === 4 ? {name: 'Movie.mp4', object: 'c'.repeat(32), size: 2 ** 40} : {});
    if (layout === 1) f.update({layout: undefined, sha512: undefined});
    const result = await f.files.thumbnail(f.ref);
    assert.equal(result.blob.type, 'image/jpeg');
    assert.equal(result.sha512, f.thumbnail.sha512);
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), jpeg);
    assert.deepEqual(f.calls.slice(-4), [['fileNeed', f.page], ['fileGet', f.page],
      ['fileNeed', f.preview], ['fileGet', f.preview]]);
    assert.ok(f.calls.every(([, path]) => ['content.json', f.catalog, f.lookup, f.folder, f.page, f.preview].includes(path)));
  }
});

test('thumbnails respect access denial and never resolve password links, assets or private entries', async () => {
  const f = fixture('denied');
  const href = 'epix://' + address + '/?file=' + '1'.repeat(32);
  for (const url of [href + '&share=v1.' + 'A'.repeat(118), asset, slot, 'epix://' + address + '/?Watch/sunset']) {
    await assert.rejects(f.files.thumbnail(url), /Lockr file/);
  }
  assert.deepEqual(f.calls, []);
  await assert.rejects(f.files.thumbnail(href), /not granted/);
  assert.deepEqual(f.calls, [['corsPermission', [address]]]);
  for (const patch of [{envelope: null}, {sealed: {}}, {name: 'clip.mp3'}, {name: 'details.pdf'}]) {
    const file = thumbnailFixture();
    file.update(patch);
    await assert.rejects(file.files.thumbnail(file.ref), /encrypted|No public thumbnail/);
    assert.ok(!file.calls.some(([, path]) => path.startsWith('data/public/')));
  }
});

test('missing or malformed thumbnail pointers leave the original usable', async () => {
  const f = thumbnailFixture({object: 'c'.repeat(32)});
  for (const patch of [null, {id: f.entry.object}, {id: f.entry.id}, {id: '../elsewhere'}, {id: 'A'.repeat(32)},
    {path: f.path}, {size: 0}, {size: 1.5}, {size: 49153}, {sha512: 'X'.repeat(64)}]) {
    f.update({thumbnail: patch && {...f.thumbnail, ...patch}});
    await assert.rejects(f.files.thumbnail(f.ref), /No public thumbnail/);
    assert.equal((await f.files.open(f.ref)).size, data.length);
  }
  assert.ok(!f.calls.some(([, path]) => path === f.preview || path === f.page));
});

test('thumbnail reads require the correct parent pin, filename, optional declaration and digest', async () => {
  const f = thumbnailFixture();
  const {size, sha512} = f.thumbnail;
  const optional = {[f.filename]: {size, sha512}};
  f.root.includes[f.page].page_sha512 = '0'.repeat(64);
  await assert.rejects(f.files.thumbnail(f.ref), /changed/);
  for (const declaration of [{}, {[f.filename]: {size: size + 1, sha512}}, {[f.filename]: {size, sha512: '1'.repeat(64)}}]) {
    f.pin(f.page, declaration);
    await assert.rejects(f.files.thumbnail(f.ref), /invalid/);
  }
  f.pin(f.page, optional, {files: optional});
  await assert.rejects(f.files.thumbnail(f.ref), /invalid/);
  assert.ok(!f.calls.some(([, path]) => path === f.preview));
  f.pin(f.page, optional);
  f.storage.set(f.preview, Buffer.alloc(size).toString('base64'));
  await assert.rejects(f.files.thumbnail(f.ref), /changed/);
});

test('a valid signature never authorizes oversize JPEG dimensions, metadata or non-JPEG data', async () => {
  const wide = Buffer.from(jpeg);
  wide.writeUInt16BE(481, wide.indexOf(Buffer.from([255, 192])) + 7);
  const metadata = marker => Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, marker, 0, 3, 0]), jpeg.subarray(2)]);
  for (const bytes of [wide, metadata(0xe1), metadata(0xfe), jpeg.subarray(0, -2), Buffer.from('<svg/>')]) {
    const f = thumbnailFixture({}, bytes);
    await assert.rejects(f.files.thumbnail(f.ref), /Invalid JPEG/);
  }
});

const subtitle = Buffer.from('WEBVTT\n\n00:00.000 --> 00:04.000\nA test cue\n');
const subtitleHash = createHash('sha512').update(subtitle).digest('hex').slice(0, 64);
const subtitleInfo = {size: subtitle.length, sha512: subtitleHash};

function videoFixture() {
  const f = watchFixture();
  const text = 'captions/sunset.en.vtt';
  const low = 'video/sunset.360p.webm';
  const info = {size: 2 ** 34, sha512, b3: '1'.repeat(64)};
  f.root.files_optional[low] = info;
  f.root.files_optional[text] = subtitleInfo;
  f.movie.captions = [{label: 'English', lang: 'en', src: text}];
  f.movie.sources.push({height: 360, src: low});
  f.declare(f.category, [f.movie]);
  f.storage.set(text, subtitle.toString('base64'));
  return {...f, low, text, info};
}

test('Watch verifies a requested WebVTT track on demand and stays pinned after catalog changes', async () => {
  const f = videoFixture();
  const file = await f.files.open(f.watch);
  assert.equal(file.playback.captions[0].label, 'English');
  assert.equal(file.playback.sources[0].label, '360p');
  assert.ok(!f.calls.some(([,args]) => [f.text, f.low].some(path => args.inner_path?.endsWith(path))));
  const track = file.playback.captions[0];
  assert.deepEqual(Buffer.from(await track.read()), subtitle);
  assert.equal(f.calls.at(-1)[1].max_bytes, subtitle.length);
  f.storage.set(f.text, Buffer.alloc(subtitle.length).toString('base64'));
  await assert.rejects(track.read(), /changed/);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(track.read(stop.signal), {name:'AbortError'});
  assert.ok(!f.calls.some(([cmd]) => cmd === 'fileReadRange'));
});

test('Watch never offers cross-Xite tracks, metadata conflicts, duplicate labels or oversized groups', async () => {
  for (const src of ['https://x.test/a.vtt', 'data/users/someone/a.vtt', 'captions/../x.vtt', 'style.css', 'cors-other/a.vtt']) {
    const f = videoFixture();
    f.root.files_optional[src] = subtitleInfo;
    f.movie.captions[0].src = src;
    f.movie.sources[1].sha512 = 'b'.repeat(64);
    f.declare(f.category, [f.movie]);
    assert.equal((await f.files.open(f.watch)).playback, undefined);
  }
  for (const mutate of [
    f => { f.movie.captions[0].lang = 'en&'; },
    f => { f.movie.captions[0].label = 'hidden\ntext'; },
    f => { f.movie.captions[0].label = 'Off'; },
    f => { f.root.files_optional[f.text] = {...subtitleInfo, size: 1048577}; },
    f => { f.movie.captions = Array(9).fill(f.movie.captions[0]); }
  ]) {
    const f = videoFixture();
    mutate(f);
    f.movie.sources.push({label: '360P', src: 'video/dupe.webm'});
    f.root.files_optional['video/dupe.webm'] = f.info;
    f.declare(f.category, [f.movie]);
    const file = await f.files.open(f.watch);
    assert.equal(file.playback.captions.length, 0);
    assert.equal(file.playback.sources.length, 1);
  }
});

function linkedFixture() {
  const f = namedFixture({name: 'Original.webm'});
  const vtt = {...f.entry, name: 'Demo.vtt', id: '1'.repeat(32), layout: 4, ...subtitleInfo};
  const alt = {...f.entry, name: 'Low.webm', id: '2'.repeat(32), size: 2 ** 34};
  const captionPath = 'data/public/objects/11/' + vtt.id + '.bin';
  const captionPage = 'data/public/objects/11/content.json';
  const path = f.path.replace(f.entry.name, alt.name);
  f.pin(captionPage, {[vtt.id + '.bin']: subtitleInfo});
  f.pin(f.manifest, {[f.entry.name]: f.info, [alt.name]: {size: alt.size, sha512}});
  f.entry.playback = {
    captions: [{id: vtt.id, sha512: vtt.sha512, label: 'French', lang: 'fr-FR'}],
    sources: [{id: alt.id, sha512: alt.sha512, label: '480p'}]
  };
  function update() { f.declare(f.folder, {files: [f.entry, vtt, alt]}); }
  update();
  const cmd = f.frame.cmd;
  const reads = [];
  const info = {inner_path: path, size: alt.size, sha512, is_downloaded: false};
  f.frame.cmd = async (command, args) => {
    const key = args?.inner_path?.slice(('cors-' + address + '/').length);
    if (![path, captionPage, captionPath].includes(key)) return cmd(command, args);
    reads.push({command, key, args});
    if (command === 'fileNeed') return 'ok';
    if (command === 'fileGet') return key === captionPage ? f.storage.get(key) : subtitle.toString('base64');
    if (command === 'optionalFileInfo') return info;
    assert.equal(command, 'fileReadRange');
    return data.toString('base64');
  };
  return {...f, update, vtt, alt, captionPage, path, reads, alternateInfo: info};
}

test('Lockr choices use sibling pins in the same verified page and load only after selection', async () => {
  const f = linkedFixture();
  const stop = new AbortController();
  const original = await f.files.open(f.ref, stop.signal);
  const {captions, sources} = original.playback;
  assert.equal(captions[0].lang, 'fr-FR');
  assert.equal(sources[0].type, 'video/webm');
  assert.equal(sources[0].size, 2 ** 34);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(Buffer.from(await captions[0].read()), subtitle);
  assert.ok(f.reads.every(row => row.key.includes('objects/11/')));
  const alt = await sources[0].open();
  assert.deepEqual([...await alt.read(alt.size - 3, alt.size)], [...data]);
  assert.deepEqual(f.reads.at(-1).args, {inner_path:'cors-' + address + '/' + f.path, offset:2 ** 34 - 3,
    length:3, sha512, local_only:false, mirror:true});
  f.storage.set(f.captionPage, f.storage.get(f.captionPage) + ' ');
  await assert.rejects(captions[0].read(), /changed/);
  f.alternateInfo.sha512 = '5'.repeat(64);
  await assert.rejects(sources[0].open(), /changed/);
  assert.deepEqual([...await original.read(0,3)], [...data]);
  stop.abort();
  await assert.rejects(alt.read(0,3), {name:'AbortError'});
  await assert.rejects(captions[0].read(), {name:'AbortError'});
});

test('Lockr ignores private, cross-folder, malformed or stale associations and preserves the original', async () => {
  for (const change of [
    file => { file.envelope = {}; },
    file => { file.folder = '1'.repeat(32); },
    file => { file.auxiliary = '9'.repeat(32); },
    file => { file.sealed = ''; },
    file => { file.path = 'elsewhere'; },
    file => { file.sha512 = '1'.repeat(64); },
    file => { file.type = 'text/html'; }
  ]) {
    const f = linkedFixture();
    change(f.vtt);
    change(f.alt);
    f.update();
    const file = await f.files.open(f.ref);
    assert.equal(file.playback, undefined);
    assert.equal(file.type, 'video/webm');
    assert.deepEqual(f.reads, []);
  }
});

test('custom local Lockr readers never fetch missing variants, pages or subtitles', async () => {
  const f = linkedFixture();
  f.info.is_downloaded = true;
  const {playback} = await f.files.openLocal(f.ref);
  await assert.rejects(playback.sources[0].open(), /not fully/);
  assert.deepEqual(Buffer.from(await playback.captions[0].read()), subtitle);
  assert.ok(f.reads.every(({command, args}) => command !== 'fileNeed' && !args.required));
});
