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
  for (const wrong of [{sha512: 'a'.repeat(64)}, {size: 16 * 1024 * 1024 + 1}]) {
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
  return {files: create({frame, links: EpixFrame.links}), ref, calls, entry, catalog, lookup, folder,
    dir, chunk, declare, root, storage};
}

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
