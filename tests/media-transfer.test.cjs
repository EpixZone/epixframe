'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const test = require('node:test');

// The package ships a CommonJS entry point. Test the internal ES module
// directly without exporting diagnostics through the public client.
const source = readFileSync(require.resolve('../src/files/transfer.js'));
const transfer = import('data:text/javascript;base64,' + source.toString('base64'));
const diagnosticsSource = readFileSync(require.resolve('../src/files/diagnostics.js'));
const diagnostics = import('data:text/javascript;base64,' + diagnosticsSource.toString('base64'));
const MiB = 1024 * 1024;
const prefix = 'data/objects/' + 'a'.repeat(32) + '/';

test('playback offsets stay within the file at startup, seeks and EOF', async () => {
  const {playbackOffset} = await transfer;
  const offset = (currentTime, duration) => playbackOffset({currentTime, duration}, 101);
  assert.equal(offset(0, NaN), 0);
  assert.equal(offset(1, 0), 0);
  assert.equal(offset(-3, 12), 0);
  assert.equal(offset(6, 12), 50);
  assert.equal(offset(12, 12), 100);
  assert.equal(offset(13, 12), 100);
});

test('the local Lockr map requires exact object lengths including the short tail', async () => {
  const {localObjects} = await transfer;
  const entries = [
    {name: '3.bin', size: 42, is_dir: false},
    {name: '0.bin', size: MiB, is_dir: false},
    {name: '1.bin', size: MiB - 1, is_dir: false},
    {name: '2.bin', size: MiB, is_dir: true},
    {name: 'unrelated.bin', size: MiB, is_dir: false}
  ];
  assert.deepEqual(localObjects(entries, 3 * MiB + 42), ['h', '.', '.', 'h']);
  assert.deepEqual(localObjects(entries, 4 * MiB), ['h', '.', '.', '.']);
  assert.deepEqual(localObjects(null, MiB + 1), ['.', '.']);
});

test('queued ranges straddling a boundary verify in order and count each object once', async () => {
  const {MediaTransfer} = await transfer;
  const size = 2 * MiB + 42;
  const track = new MediaTransfer({size, objects: ['.', '.', '.'], path: prefix});
  const view = () => track.snapshot(0);
  track.queue(MiB - 5, MiB + 3);
  track.queue(MiB + 2, MiB + 8);
  assert.equal(view().map, 'qq.');
  track.begin(0);
  assert.equal(view().map, 'dq.');
  track.verified(0);
  track.begin(1);
  assert.equal(view().map, 'hd.');
  assert.equal(view().have, MiB);
  track.verified(1);
  track.served(MiB - 5, MiB + 3);
  track.served(MiB + 2, MiB + 8);
  assert.equal(view().map, 'hh.');
  assert.equal(view().have, 2 * MiB);
  assert.equal(view().complete, false);
  assert.equal(track.delivered, 14);
  assert.equal(track.reads, 2);
  track.queue(2 * MiB, size);
  track.begin(2);
  track.verified(2);
  track.served(2 * MiB, size);
  assert.equal(view().have, size);
  assert.equal(view().complete, true);
  assert.equal(track.snapshot(size - 1).ahead, 1);
});

test('local lead stops at gaps and diagnostics are scoped to the active Lockr object', async () => {
  const {MediaTransfer} = await transfer;
  const calls = [];
  const track = new MediaTransfer({
    path: prefix, size: 3 * MiB + 12, objects: ['h', '.', 'h', 'h'],
    signal: new AbortController().signal,
    request: async (...args) => { calls.push(args); return {rate_in: 32, have: MiB}; }
  });
  assert.equal(track.snapshot(11).ahead, MiB - 11);
  assert.equal(track.snapshot(MiB).ahead, 0);
  assert.equal(track.snapshot(2 * MiB + 10).ahead, MiB + 2);
  await track.sample(() => 2 * MiB + 10);
  assert.equal(track.snapshot(2 * MiB).stats.rate_in, 32);
  assert.equal(track.snapshot(0).stats, null);
  track.begin(1);
  await track.sample(() => 3 * MiB + 8);
  assert.equal(track.snapshot(0).index, 1);
  assert.equal(track.snapshot(0).have, 2 * MiB + 12);
  assert.deepEqual(calls, [
    ['fileTransferStats', {inner_path: prefix + '2.bin', offset: 10}],
    ['fileTransferStats', {inner_path: prefix + '1.bin', offset: MiB - 1}]
  ]);
});

test('peer percentages and maps come from a single sample without exposing peer addresses', async () => {
  const {MediaTransfer} = await transfer;
  const {peerRows} = await diagnostics;
  const peers = [
    {rate: 1, address: 'hidden', availability: {have: 0, size: MiB, map: '..', age: 0}},
    {rate: 15, transport: 'quic', availability: {have: MiB / 2, size: MiB, map: 'hpp.', age: 9}},
    {rate: 2, transport: 'hidden', url: 'hidden'}
  ];
  const calls = [];
  const path = 'data/public/Clips/show.webm';
  const track = new MediaTransfer({
    path, size: MiB, signal: new AbortController().signal,
    request: async (...args) => { calls.push(args); return {peers}; }
  });
  await track.sample(() => 15);
  const rows = peerRows(track.snapshot(15));
  assert.deepEqual(rows.map(row => row.label), [
    'Peer 1 QUIC · 50% of file · 9 s ago', 'Peer 2 · Availability unknown', 'Peer 3 · 0% of file · just now'
  ]);
  assert.deepEqual(rows.map(row => row.map), ['hpp.', undefined, '..']);
  assert.doesNotMatch(JSON.stringify(rows), /hidden/);
  assert.deepEqual(calls, [['fileTransferStats', {inner_path: path, offset: 15}]]);
  assert.equal(peers[0].rate, 1);
});

test('legacy availability always names the active chunk and uses its actual tail size', async () => {
  const {MediaTransfer} = await transfer;
  const {peerRows} = await diagnostics;
  const peers = [{availability: {have: 24, size: 24, map: 'h', age: 1}}];
  const track = new MediaTransfer({
    path: prefix, size: MiB + 24, objects: ['.', '.'],
    signal: new AbortController().signal, request: async () => ({peers})
  });
  await track.sample(() => MiB);
  assert.equal(peerRows(track.snapshot(MiB))[0].label, 'Peer 1 · 100% of chunk 2 · 1 s ago');
  assert.deepEqual(peerRows(track.snapshot(0)), []);
  await track.sample(() => 0);
  assert.equal(peerRows(track.snapshot(0))[0].label, 'Peer 1 · Availability unknown');
});

test('malformed peer reports remain unknown and incomplete files never round to full', async () => {
  const {peerRows} = await diagnostics;
  const report = {have: MiB - 1, size: MiB, map: 'hp', age: 9};
  const show = patch => peerRows({size: MiB, stats: {peers: [null, {availability: {...report, ...patch}}]}})[0];
  assert.match(show({}).label, /99\.9% of file/);
  assert.match(show({have: 1, map: 'p.'}).label, /<0\.1% of file/);
  for (const patch of [{have: -1}, {have: MiB + 1}, {have: 0.5}, {size: 1}, {age: -1}, {age: 'bad'},
    {map: ''}, {map: 'h'.repeat(101)}, {map: 'hqd.'}, {map: '<img>'}]) {
    const row = show(patch);
    assert.equal(row.label, 'Peer 1 · Availability unknown');
    assert.equal(row.map, undefined);
  }
});

test('a peer strip paints only availability cells with no playback cursor', async () => {
  const {drawChunks} = await diagnostics;
  const fills = [];
  const ctx = {clearRect() {}, fillRect() { fills.push(this.fillStyle); }};
  const strip = {clientWidth: 135, height: 18, getContext: () => ctx};
  drawChunks(strip, 'hp.');
  assert.deepEqual(fills, ['#43d4c6', '#258784', '#435366']);
  drawChunks(strip, 'hp.', 0.2);
  assert.equal(fills.length, 8);
});

test('a verified ordinary file overrides stale node counts while retaining its reported groups', async () => {
  const {MediaTransfer} = await transfer;
  const path = 'gallery/sample.webm';
  const calls = [];
  const track = new MediaTransfer({
    path, size: MiB, signal: new AbortController().signal,
    request: async (...args) => {
      calls.push(args);
      return {size: 0, have: 524288, have_ahead: 42, chunks: {map: 'hpdq.', groups: 64, cells: 5}};
    }
  });
  await track.sample(() => 17);
  assert.deepEqual(calls, [['fileTransferStats', {inner_path: path, offset: 17}]]);
  const partial = track.snapshot(17);
  assert.equal(partial.map, 'hpdq.');
  assert.equal(partial.have, 524288);
  assert.equal(partial.groups, 64);
  assert.equal(partial.ahead, 42);
  track.verified(0);
  const complete = track.snapshot(17);
  assert.equal(complete.complete, true);
  assert.equal(complete.map, 'hhhhh');
  assert.equal(complete.groups, 64);
  assert.equal(complete.have, MiB);
  assert.equal(complete.ahead, MiB - 17);
});

test('unavailable, malformed or denied diagnostics do not interrupt a local preview', async () => {
  const {MediaTransfer} = await transfer;
  const replies = [{peers: [], peers_known: 0}, {chunks: {map: '<html>'}}, null];
  const track = new MediaTransfer({
    path: 'track.mp3', size: 333, signal: new AbortController().signal,
    request: async () => {
      if (replies.length) return replies.shift();
      throw new Error('Unavailable');
    }
  });
  track.verified(0);
  for (let i = 0; i < 4; i++) {
    await track.sample(() => 0);
    const view = track.snapshot(0);
    assert.equal(view.complete, true);
    assert.equal(view.have, 333);
    assert.equal(view.map, 'h');
    assert.equal(view.groups, null);
  }
  assert.equal(track.snapshot(0).stats, null);
});

test('only one sample runs at a time and late replies after seeking or closing are ignored', async () => {
  const {MediaTransfer} = await transfer;
  const controller = new AbortController();
  const replies = [];
  const track = new MediaTransfer({
    path: prefix, size: 2 * MiB, objects: ['.', '.'], signal: controller.signal,
    request: () => new Promise(resolve => replies.push(resolve))
  });
  let cursor = 0;
  const sample = () => track.sample(() => cursor);
  const first = sample();
  const overlap = sample();
  assert.equal(replies.length, 1);
  cursor = MiB;
  replies[0]({rate_in: 99});
  await Promise.all([first, overlap]);
  assert.equal(track.snapshot(0).stats, null);
  assert.equal(track.snapshot(cursor).stats, null);
  const second = sample();
  controller.abort();
  replies[1]({rate_in: 100});
  await second;
  await sample();
  assert.equal(replies.length, 2);
  assert.equal(track.snapshot(cursor).stats, null);
});

test('a first paused video seek waits for progress, honors the latest target and stops on close', async () => {
  const source = readFileSync(require.resolve('../src/files/controls.js'));
  const {seekController} = await import('data:text/javascript;base64,' + source.toString('base64'));
  const create = () => Object.assign(new EventTarget(), {
    tagName: 'VIDEO', played: {length: 0}, paused: true, duration: 3600, currentTime: 0, preload: 'metadata'
  });
  const controller = new AbortController();
  const player = create();
  const position = seekController(player, controller.signal);
  position.move(2800);
  position.move(position.time() + 10);
  assert.equal(player.preload, 'auto');
  assert.equal(player.currentTime, 0);
  player.dispatchEvent(new Event('progress'));
  assert.equal(player.currentTime, 2810);
  position.move(3700);
  assert.equal(player.currentTime, 3600);
  const other = create();
  seekController(other, controller.signal).move(2400);
  controller.abort();
  other.dispatchEvent(new Event('progress'));
  assert.equal(other.currentTime, 0);
});
