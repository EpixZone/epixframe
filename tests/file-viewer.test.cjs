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
  for (const ref of [slot, asset, make('sample.mp3'), make('clips/file.webm'), make('report.pdf'),
    'epix://' + address + '/?file=' + 'b'.repeat(32)]) {
    assert.equal(files.portableText(ref.replace('epix://', 'http://localhost:8192/')), ref);
    assert.equal(files.accepts(ref), true);
    assert.equal(files.isPicture(ref), false);
  }
  for (const ref of ['a.svg', 'a.html', '.hidden/a.jpg', 'a/../b.jpg', 'a/%2fb.jpg', 'a//b.mp3',
    'data/users/alice.epix/nested/file.pdf', 'data/users/guest/image.png']) {
    assert.equal(files.accepts(make(ref)), false);
  }
  assert.deepEqual(calls, []);
});

test('no manifest or file is read after a denial or cancellation', async () => {
  for (const url of [slot, asset]) {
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
  assert.deepEqual([...await reader.read(1, 3)], [14, 25]);
  await assert.rejects(reader.read(0, 4), /range/);
  controller.abort();
  await assert.rejects(reader.read(0, 1), {name: 'AbortError'});
});

test('pinned Xite files require the exact manifest entry, revision, length and bytes', async () => {
  const {files, calls} = fixture();
  const reader = await files.open(asset);
  assert.equal(reader.name, 'cover.png');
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
