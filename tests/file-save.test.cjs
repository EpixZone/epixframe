'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const {once} = require('node:events');
const {saveFile} = require('../dist/epix-save.js');

const channel = 'epix-files/save/1';
const scope = 'https://example.content.epix/';
const MiB = 1024 * 1024;

function worker() {
  const events = {};
  const self = {
    registration: {scope},
    addEventListener(name, fn) { events[name] = fn; }
  };
  const filename = require.resolve('../extras/lockr-worker.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    self, Headers, Response, URL, ReadableStream, Uint8Array, MessageChannel, setTimeout, clearTimeout
  }, {filename});

  const token = '1'.repeat(32);
  function register(port, data = {}, settings = {}) {
    events.message({
      source: {type:'window'}, origin:new URL(scope).origin, ports:[port], ...settings,
      data: {channel, token, size:MiB + 2, name:'Café (1).zip', ...data}
    });
  }
  function request(override = {}) {
    let result;
    events.fetch({
      request: {url:scope + '.epix-save/' + token, method:'GET', mode:'navigate', destination:'iframe',
        headers:new Headers(), ...override},
      respondWith(value) { result = value; }
    });
    return result;
  }
  return {register, request};
}

test('only an isolated window can register a one-use download with a valid name and size', () => {
  const {register, request} = worker();
  const port = {postMessage() { assert.fail('untrusted registration'); }};
  for (const data of [{name:'a\nHeader: bad'}, {name:'../secrets'}, {size:0}, {size:2**53}, {token:'incomplete'}]) {
    register(port, data);
  }
  register(port, {}, {source:{type:'worker'}});
  register(port, {}, {origin:'https://other.content.epix'});
  assert.equal(request().status, 404);
});

test('downloads require iframe navigation, reject replays and pull one range per read', async () => {
  const {register, request} = worker();
  const {port1, port2} = new MessageChannel();
  register(port2);
  assert.deepEqual(await once(port1, 'message'), ['ready']);
  for (const invalid of [{destination:'document'}, {destination:'script'}, {mode:'no-cors'},
    {destination:''}, {method:'POST'}, {headers:new Headers({Range:'bytes=0-1'})}]) {
    assert.equal(request(invalid).status, 404);
  }
  const response = request();
  assert.equal(request().status, 404);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(response.headers.get('Content-Length'), String(MiB + 2));
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.equal(response.headers.get('Content-Disposition'), "attachment; filename*=UTF-8''Caf%C3%A9%20%281%29.zip");
  const reader = response.body.getReader();
  const offsets = [];
  port1.on('message', message => offsets.push(message));
  const first = reader.read();
  assert.deepEqual(await once(port1, 'message'), [0]);
  port1.postMessage(new Uint8Array(MiB));
  assert.equal((await first).value.length, MiB);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(offsets, [0]);
  const last = reader.read();
  assert.deepEqual(await once(port1, 'message'), [MiB]);
  const done = once(port1, 'message');
  port1.postMessage(Uint8Array.of(1, 2));
  assert.deepEqual([...(await last).value], [1, 2]);
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(await done, ['done']);
  port1.close();
});

test('aborting a download or returning too few bytes closes the private port', async () => {
  for (const cancel of [false,true]) {
    const {register, request} = worker();
    const {port1, port2} = new MessageChannel();
    register(port2);
    await once(port1, 'message');
    const reader = request().body.getReader();
    const read = reader.read();
    await once(port1, 'message');
    const closed = once(port1, 'message');
    if (cancel) {
      await reader.cancel();
      assert.equal((await read).done, true);
    } else {
      port1.postMessage(new Uint8Array(1));
      await assert.rejects(read, /interrupted/);
    }
    assert.deepEqual(await closed, ['cancel']);
    port1.close();
  }
});

test('large files cannot fall back to whole-file reads on a shared gateway', async () => {
  const reader = {
    size: 2 ** 40,
    signal: new AbortController().signal,
    read() { assert.fail('unexpected read'); },
    materialize() { assert.fail('unexpected full download'); }
  };
  const controlPage = async () => { throw new Error('no isolated worker'); };
  await assert.rejects(saveFile({reader,name:'test.zip',controlPage}), /no isolated worker/);
});

test('a disk writer gets sequential exact ranges and aborts on a short read', async () => {
  const filename = require.resolve('../dist/epix-save.js');
  const context = vm.createContext({Uint8Array, navigator:{userActivation:{isActive:true}}});
  context.window = context.self = context.top = context;
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, {filename});
  for (const short of [false,true]) {
    const size = 17 * MiB + 7;
    let offset = 0;
    let state = 'open';
    const writer = {
      async write(bytes) { offset += bytes.length; },
      async abort() { state = 'aborted'; },
      async close() { state = 'closed'; }
    };
    context.showSaveFilePicker = async ({suggestedName}) => {
      assert.equal(suggestedName, 'test.zip');
      return {createWritable: async () => writer};
    };
    const reader = {
      size, signal: new AbortController().signal,
      async read(start,end) {
        assert.equal(start, offset);
        assert.equal(end, Math.min(start + MiB, size));
        return new Uint8Array(end - start - Number(short));
      }
    };
    const pending = context.EpixSave.saveFile({reader,name:' . test.zip' + '. '.repeat(25000)});
    if (short) await assert.rejects(pending, /Incomplete download/);
    else await pending;
    assert.equal(state, short ? 'aborted' : 'closed');
    assert.equal(offset, short ? 0 : size);
  }
});
