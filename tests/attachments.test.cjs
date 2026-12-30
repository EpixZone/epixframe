'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const test = require('node:test');
const {load} = require('./harness.cjs');
const provider = 'epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a';
const owner = 'epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu';
const link = 'epix://' + owner + '/?file=' + '1'.repeat(32);
const image = {name: 'clipboard.png', size: 12};
const source = name => import('data:text/javascript;base64,' +
  readFileSync(require.resolve('../src/files/' + name + '.js')).toString('base64'));

test('a picker requires a supporting wrapper, matching origin and valid address', () => {
  const h = load({href: 'http://epix-' + owner + '.localhost:42231/?wrapper_nonce=ready123'});
  h.ctx.MessageChannel = MessageChannel;
  const frame = h.frame();
  const parent = 'http://127.0.0.1:42231';
  const open = {cmd: 'wrapperOpenedWebsocket', xitePicker: true};
  h.deliver(open, 'https://example.org');
  h.deliver(open, parent, {});
  assert.throws(() => frame.openPicker(provider), /updated/);
  h.deliver(open, parent);
  assert.throws(() => frame.openPicker(provider + '/'), /address/);
  let request;
  h.ctx.parent.postMessage = (message, origin, ports) => { request = {message, origin, ports}; };
  const port = frame.openPicker(provider);
  assert.equal(request.origin, parent);
  assert.deepEqual({...request.message}, {cmd: 'wrapperOpenPicker', wrapper_nonce: 'ready123', address: provider});
  assert.equal(request.ports.length, 1);
  request.ports[0].close();
  port.close();
  h.deliver({cmd: 'wrapperClosedWebsocket'}, parent);
  assert.throws(() => frame.openPicker(provider), /updated/);
});

async function fixture() {
  const {createPicker} = await source('picker');
  const h = load();
  const frame = h.frame();
  const sent = [], inserted = [], states = [];
  let port;
  frame.openPicker = address => {
    assert.equal(address, provider);
    port = {postMessage: message => sent.push(message), close() { this.closed = true; }};
    return port;
  };
  const picker = createPicker({
    address: provider, getFrame: () => frame,
    validAddress: h.ctx.EpixFrame.links.validAddress,
    update: state => states.push(state),
    insert: (links, cursor) => inserted.push({links, cursor})
  });
  return {
    h, picker, sent, inserted, state: () => states.at(-1), port: () => port,
    receive: data => port.onmessage({data})
  };
}

test('paste keeps cursor and draft private, stages files until ready, and serializes batches', async () => {
  const f = await fixture();
  const cursor = {index: 5, value: 'draft'};
  f.picker.add([image], cursor);
  f.receive({type: 'result', links: [link]});
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.inserted, []);
  f.receive({type: 'ready'});
  f.receive({type: 'ready'});
  f.picker.add([image], {index: 7});
  assert.deepEqual(f.sent, [{type: 'request', files: [image]}]);
  f.receive({type: 'progress', done: 1, total: 4});
  assert.equal(f.state().percent, 25);
  assert.equal(f.state().waiting, 1);
  f.receive({type: 'result', links: [link], keepOpen: true});
  assert.deepEqual(f.inserted, [{links: [link], cursor}]);
  assert.equal(f.sent.length, 2);
  f.receive({type: 'result', links: [link], keepOpen: true});
  f.receive({type: 'result', links: [link]});
  assert.equal(f.inserted.length, 2);
  assert.equal(f.picker.pending(), false);
  assert.equal(f.state().connected, true);
  f.picker.cancel();
  assert.equal(f.sent.at(-1).type, 'cancel');
  assert.ok(f.port().closed);
});

test('retry reuses the queued file and a closed popup cannot insert a late result', async () => {
  const f = await fixture();
  f.picker.add([image]);
  const stale = f.port().onmessage;
  f.receive({type: 'unavailable'});
  assert.ok(f.picker.pending());
  assert.equal(f.state().connected, false);
  f.picker.add([]);
  f.receive({type: 'ready'});
  assert.deepEqual(f.sent.at(-1).files, [image]);
  stale({data: {type: 'result', links: [link]}});
  assert.equal(f.inserted.length, 0);
  f.picker.add([]);
  assert.equal(f.sent.at(-1).type, 'focus');
  f.receive({type: 'result', links: [link]});
  assert.equal(f.sent.at(-1).type, 'done');
  assert.equal(f.picker.pending(), false);
  assert.ok(f.port().closed);
});

test('changing identity or losing the wrapper clears all pending file references', async () => {
  for (const message of [{cmd: 'setSiteInfo', params: {event: ['cert_changed']}}, {cmd: 'wrapperClosedWebsocket'}]) {
    const f = await fixture();
    f.picker.add([image]);
    f.receive({type: 'ready'});
    f.h.deliver(message);
    assert.equal(f.picker.pending(), false);
    assert.ok(f.port().closed);
    assert.equal(f.inserted.length, 0);
  }
});

test('only canonical Lockr IDs are accepted, with no passwords, fragments or extra text', async () => {
  const wrongAddress = link.replace(owner, owner.slice(0, -1) + 'a');
  for (const links of [[], [link, 'https://example.org/'], [link + '&password=x'], [link + '#secret'],
    [link + '\n'], [wrongAddress], [link.slice(0, -1)], Array(101).fill(link)]) {
    const f = await fixture();
    f.picker.add([]);
    f.receive({type: 'ready'});
    f.receive({type: 'result', links});
    assert.deepEqual(f.inserted, []);
    assert.match(f.state().status, /invalid/);
    assert.equal(f.picker.pending(), false);
  }
});

test('large selections split cleanly without extending approval past a closed session', async () => {
  const f = await fixture();
  f.picker.add([{size: 0}]);
  assert.equal(f.picker.pending(), false);
  f.picker.add(Array(101).fill(image));
  f.receive({type: 'ready'});
  assert.equal(f.sent[0].files.length, 100);
  f.receive({type: 'result', links: [link]});
  assert.equal(f.state().connected, false);
  assert.equal(f.picker.pending(), true);
  f.picker.add([]);
  f.receive({type: 'ready'});
  assert.equal(f.sent.at(-1).files.length, 1);
  f.picker.cancel();
});

test('plain editors preserve edits made during the upload and reject a read-only result', async () => {
  const {captureCursor, insertLinks} = await source('attachment-editor');
  const editor = {
    value: 'before', selectionEnd: 6, isConnected: true, matches: () => false,
    closest: () => null, dispatchEvent(event) { this.changed = event.type; },
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); }
  };
  const cursor = captureCursor(editor, {});
  editor.value += ' after';
  editor.selectionEnd = editor.value.length;
  assert.ok(insertLinks(editor, {}, [link], cursor));
  assert.equal(editor.value, 'before after\n' + link);
  assert.equal(editor.changed, 'input');
  editor.readOnly = true;
  assert.equal(insertLinks(editor, {}, [link], cursor), false);
});
