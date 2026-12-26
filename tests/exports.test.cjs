'use strict';

// The ESM `epixFrame` export and the UMD `window.epixFrame` both behave as
// the shared, lazily created EpixFrame instance.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { load } = require('./harness.cjs');

const ESM = pathToFileURL(path.join(__dirname, '..', 'dist', 'epixframe.esm.js')).href;

test('ESM epixFrame is usable as the singleton object and as a getter', async () => {
  const mod = await import(ESM);
  assert.equal(typeof mod.epixFrame.siteInfo, 'function');
  assert.equal(typeof mod.epixFrame.cmd, 'function');
  const instance = mod.epixFrame();
  assert.ok(instance instanceof mod.EpixFrame);
  assert.equal(mod.epixFrame(), instance, 'always the same instance');
  assert.ok(mod.epixFrame instanceof mod.EpixFrame);
  assert.equal(mod.epixFrame.isEmbedded, false);
  mod.epixFrame.custom = 42;
  assert.equal(instance.custom, 42);
  assert.ok('siteInfo' in mod.epixFrame);
  assert.equal('_singleton' in mod, false);
});

test('ESM watches use the subclass bridge and stop on unsubscribe', async () => {
  const { EpixFrame } = await import(ESM);
  const reads = [];
  class Reader extends EpixFrame {
    cmd(command, args, callback) {
      assert.equal(command, 'dbQuery');
      assert.deepEqual(args, ['SELECT title FROM post']);
      reads.push(callback);
    }
    onRequest() {}
  }
  const frame = new Reader();
  const titles = [];
  const watch = frame.watchDbQuery('SELECT title FROM post', rows => titles.push(rows[0].title), { interval: 0 });
  const change = { data: { cmd: 'setSiteInfo', params: { event: ['file_done', 'data.json'] } } };
  reads[0]([{ title: 'First' }]);
  frame._onMessage(change);
  reads[1]([{ title: 'Second' }]);
  watch.unsubscribe();
  frame._onMessage(change);
  assert.equal(reads.length, 2);
  assert.deepEqual(titles, ['First', 'Second']);
});

test('UMD window.epixFrame is the same instance as the module singleton', () => {
  const h = load();
  const viaWindow = h.ctx.epixFrame;
  assert.ok(viaWindow instanceof h.ctx.EpixFrame);
  assert.equal(h.ctx.EpixFrameModule.epixFrame(), viaWindow);
  assert.equal(h.ctx.epixFrame, viaWindow);
});

test('loading the UMD build creates no frame until window.epixFrame is used', () => {
  const h = load();
  assert.equal(h.sent.length, 0, 'no innerReady before first use');
  void h.ctx.epixFrame;
  assert.equal(h.sent[0].cmd, 'innerReady');
});
