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

test('telemetry distinguishes a missing middle range from unknown and complementary peer reports', async () => {
  const {health, coverage, peerRows} = await diagnostics;
  const size = 3 * 16384;
  const peer = (map, age = 1) => ({availability:{size, have: 16384, age, map}});
  const snapshot = {size, ahead: 0, sampledOffset: 16385, stats: {have_ahead: 0, peers: [peer('h..'), peer('..h')]}};
  const player = {duration: 30, currentTime: 10, playbackRate: 1, buffered: {length: 0}};
  assert.equal(coverage(snapshot), 'No coverage reported');
  assert.match(health(snapshot, player).note, /requested range/);
  snapshot.stats.peers.push(peer('.p.'));
  assert.equal(coverage(snapshot), 'Uncertain');
  snapshot.stats.peers.push(peer('.h.'));
  assert.equal(coverage(snapshot), 'Reported available');
  assert.doesNotMatch(health(snapshot, player).note, /requested range/);
  snapshot.stats.peers = [peer('.h.', 90)];
  assert.equal(coverage(snapshot), 'Unknown');
  assert.equal(peerRows(snapshot)[0].label, 'Peer 1 · Availability unknown');
  snapshot.stats.peers = [];
  snapshot.stats.peers_known = 0;
  assert.match(health(snapshot, player).note, /No peers found/);
  snapshot.stats.peers_known = 6;
  snapshot.stats.session = {connected:0, dialed:2, age:4};
  assert.match(health(snapshot, player).note, /could not connect/);
  snapshot.complete = true;
  assert.match(health(snapshot, player).note, /offline/);
});

test('active range sampling follows byte requests instead of estimated time until data arrives', async () => {
  const {MediaTransfer} = await transfer;
  const target = 64 * MiB;
  const calls = [];
  const track = new MediaTransfer({
    path: 'movie.mp4', size: target + 3, signal: new AbortController().signal,
    request: async (_, {offset}) => { calls.push(offset); return {}; }
  });
  track.begin(0, target);
  await track.sample(() => 10);
  assert.equal(track.snapshot(11).sampledOffset, target);
  track.served(target, target + 3);
  await track.sample(() => 11);
  assert.deepEqual(calls, [target, 11]);
});

test('WebVTT tracks are bounded, well-formed UTF-8 with timed cues and no styles', () => {
  const {validateVtt} = require('../dist/epix-playback.js');
  const valid = 'WEBVTT\n\n1\n00:00.100 --> 01:00:02.500 align:center\nA cue\n';
  assert.equal(validateVtt(Buffer.from(valid)), true);
  assert.equal(validateVtt(Buffer.from('\ufeff' + valid.replaceAll('\n', '\r\n'))), true);
  for (const track of ['WEBVTT', 'WEBVTT\n\nNOTE\n00:00.000 --> 00:01.000\nno', valid.replace('WEBVTT','WEBVTTinvalid'),
    valid.replace('01:00:02.500','00:00.100'), valid.replace('00:00.100','00:60.100'), valid.replace('A cue',''),
    valid + '\0', valid + '\nSTYLE\n::cue { color: red }', valid + 'x'.repeat(MiB)]) {
    assert.equal(validateVtt(Buffer.from(track)), false);
  }
  assert.equal(validateVtt(Buffer.concat([Buffer.from(valid), Buffer.of(255)])), false);
  assert.equal(validateVtt(null), false);
});

test('diagnostics distinguish access, codec, unavailable ranges and integrity without raw errors', () => {
  const {diagnosis} = require('../dist/epix-playback.js');
  assert.match(diagnosis({code: 4}), /decode/);
  assert.match(diagnosis({name: 'NotSupportedError'}), /decode/);
  assert.match(diagnosis(new Error('Range unavailable')), /peer coverage/);
  assert.match(diagnosis(new Error('Permission denied: file.webm')), /not granted/);
  assert.match(diagnosis('Signed file changed'), /verified/);
  assert.doesNotMatch(diagnosis({message: 'peer 127.0.0.1:1133 failed'}), /127|1133/);
});

test('the standalone player exports the shared transport and counts sealed object overhead only for peer reports', async () => {
  const {MediaTransfer, mountPlayback, switchTransfer, attach} = require('../dist/epix-playback.js');
  for (const fn of [mountPlayback, switchTransfer, attach]) assert.equal(typeof fn, 'function');
  const {peerRows} = await diagnostics;
  const track = new MediaTransfer({
    size: MiB + 10, path: prefix, objects: ['h', '.'], objectOverhead: 40,
    signal: new AbortController().signal,
    async request(cmd, {inner_path, offset}) {
      assert.equal(cmd, 'fileTransferStats');
      assert.equal(inner_path, prefix + '1.bin');
      assert.equal(offset, 1);
      return {peers: [{availability: {size: 50, have: 50, age: 1, map: 'h'}}]};
    }
  });
  await track.sample(() => MiB + 1);
  const view = track.snapshot(MiB + 1);
  assert.equal(view.size, MiB + 10);
  assert.equal(view.have, MiB);
  assert.equal(view.chunkSize, 50);
  assert.match(peerRows(view)[0].label, /100% of chunk 2/);
});
