'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./harness.cjs');

const loopback = 'http://epix-epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu.localhost:42222/';
const hybrid = 'epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n';
const hybridLocal = `http://${hybrid}.localhost:42222/`;
const nodeOrigin = 'http://127.0.0.1:42222';

test('only the wrapper can complete a pending command or send events', async () => {
  const h = load();
  const frame = h.frame();
  const info = frame.siteInfo();
  const to = h.lastSent('siteInfo').id;
  const other = {};
  const response = { cmd: 'response', to, result: 'unexpected' };
  h.deliver(response, nodeOrigin, other);
  h.deliver(response, 'null');
  h.deliver(response, 'http://127.0.0.1:8500');
  assert.ok(frame.waiting_cb[to]);
  h.respond('siteInfo', 'ready');
  assert.equal(await info, 'ready');

  const events = [];
  frame.once('request', function (name) {
    assert.equal(this, frame);
    events.push(name);
  });
  h.deliver({ cmd: 'other-frame' }, nodeOrigin, other);
  h.deliver({ cmd: 'other-origin' }, 'https://example.org');
  h.deliver({ cmd: 'first' });
  h.deliver({ cmd: 'second' });
  assert.deepEqual(events, ['first']);
});

test('commands and raw replies target the exact wrapper origin', () => {
  for (const [href, origin] of [
    ['https://gateway.example/epix1talk/', 'https://gateway.example'],
    ['https://talk.content.epix/', 'https://talk.epix'],
    ['https://epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu.content.epix/',
      'https://epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu'],
    [`https://${hybrid}.content.epix/`, `https://${hybrid}.epix`],
    [`https://${hybrid}.content.epix/`, `https://${hybrid}`],
    [hybridLocal, nodeOrigin],
    [hybridLocal, 'http://localhost:42222'],
    [hybridLocal, 'http://[::1]:42222'],
    [loopback, nodeOrigin],
    [loopback, 'http://localhost:42222'],
    [loopback, 'http://[::1]:42222'],
  ]) {
    const h = load({ href, ancestorOrigins: [origin] });
    h.frame();
    h.deliver({ cmd: 'ping', id: 42 }, origin);
    assert.deepEqual(h.sent.map(m => m.cmd), ['innerReady', 'wrapperGetState', 'response']);
    assert.deepEqual(h.targets, [origin, origin, origin]);
    assert.equal(h.lastSent('response').result, 'pong');
  }
});

test('other localhost subdomains cannot select a loopback wrapper', () => {
  for (const label of [hybrid.slice(0, -1), hybrid + 'q', 'epix-' + hybrid,
    hybrid.slice(0, -1) + 'b', 'sub.' + hybrid, hybrid + '.localhost.example']) {
    const href = `http://${label}.localhost:42222/`;
    const h = load({ href, ancestorOrigins: [nodeOrigin] });
    h.frame();
    h.deliver({ cmd: 'ping', id: 1 }, nodeOrigin);
    assert.equal(h.lastSent('response'), undefined);
    assert.deepEqual(h.targets, [new URL(href).origin, new URL(href).origin]);
  }
});

for (const href of [loopback, hybridLocal]) {
  test(`without metadata, ${new URL(href).hostname} pins the first wrapper reply`, () => {
    const h = load({ href });
    const frame = h.frame();
    const aliases = [nodeOrigin, 'http://localhost:42222', 'http://[::1]:42222'];
    assert.deepEqual(h.targets, [...aliases, ...aliases]);
    h.deliver({ cmd: 'ping', id: 1 }, 'http://localhost:1234');
    assert.equal(h.lastSent('response'), undefined);
    h.deliver({ cmd: 'ping', id: 2 }, aliases[1]);
    h.deliver({ cmd: 'ping', id: 3 }, nodeOrigin);
    assert.equal(h.lastSent('response').to, 2);
    frame.response(4, 'ok');
    assert.deepEqual(h.targets.slice(6), [aliases[1], aliases[1]]);
  });
}

test('response errors preserve promise rejection and callback behavior', async () => {
  const h = load();
  const frame = h.frame();
  h.deliver({ cmd: 'response', to: 'constructor' });
  const failure = { error: 'offline' };
  const pending = frame.siteInfo();
  h.respond('siteInfo', failure);
  await assert.rejects(pending, error => error === failure);
  let reply;
  frame.cmd('siteInfo', data => { reply = data; });
  h.respond('siteInfo', failure);
  assert.equal(reply, failure);
});

test('long transfers recycle page IDs and skip pending replies on both send paths', async () => {
  const h = load();
  const frame = h.frame();
  frame._nextId = 1;
  const first = frame.siteInfo();
  const reserved = h.lastSent('siteInfo').id;
  assert.equal(reserved, 1);
  frame._nextId = 999999;
  const last = frame.fileList('data/public');
  assert.equal(h.lastSent('fileList').id, 999999);
  h.deliver({cmd:'ping', id:42});
  // ID 1 belongs to siteInfo and 2 belongs to the initial wrapperGetState.
  assert.equal(h.lastSent('response').id, 3);
  frame._nextId = 999999;
  const next = frame.fileRules('data/public');
  assert.equal(h.lastSent('fileRules').id, 3);
  h.respond('fileList', ['ok']);
  h.respond('fileRules', 'rules');
  h.respond('siteInfo', 'original');
  assert.deepEqual(await Promise.all([first,last,next]), ['original',['ok'],'rules']);
});
