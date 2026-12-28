'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./harness.cjs');

const legacy = 'epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs';
const hybrid = 'epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n';
const path = '/photos/lake.png?revision=3';
const copied = 'http://127.0.0.1:42230/' + hybrid + path;
const ref = 'epix://' + hybrid + path;
const accepts = link => link === ref;

test('gateway and proxy links round trip on a different port without starting the bridge', () => {
  const { ctx, sent, fetchCalls } = load();
  const links = ctx.EpixFrame.links;
  for (const address of [legacy, hybrid]) {
    const portable = 'epix://' + address + path;
    const local = address === hybrid ? address : 'epix-' + address;
    for (const base of ['http://127.0.0.1:42230/' + address, 'http://localhost/' + address,
      'http://[::1]:8080/' + address, 'http://' + local + '.localhost:81',
      'https://' + address + '.epix', 'https://' + address + '.content.epix']) {
      assert.equal(links.toEpix(base + path), portable);
    }
    assert.equal(links.toLocal(portable, 'http://localhost:42231'), 'http://localhost:42231/' + address + path);
    assert.equal(links.toLocal(portable, 'https://reader.epix:8443'), 'https://' + address + '.epix:8443' + path);
  }
  assert.equal(sent.length + fetchCalls.length, 0);
});

test('rejects untrusted hosts, invalid checksums, ambiguous paths and wrapper keys', () => {
  const { links } = load().ctx.EpixFrame;
  for (const url of [
    copied.replace('127.0.0.1', 'localhost.other'), copied.replace('127.0.0.1', 'user@localhost'),
    copied.replace('42230', '65536'), copied.replace(hybrid, hybrid.slice(0, -1) + 'q'),
    copied.replace('photos', '../photos'), copied.replace('photos', '%2e%2e/photos'),
    copied.replace('photos', '/photos'), copied + '&ajax_key=secret', copied + '&wrapper_nonce=secret',
    copied + '#fragment', 'https://example.org/?next=' + copied,
  ]) assert.equal(links.toEpix(url), null, url);
  assert.equal(links.toLocal(ref, 'https://reader.epix/path'), null);
  assert.equal(links.toLocal(ref, 'file://'), null);
  assert.equal(links.toLocal('epix://' + legacy + '/../x', 'http://localhost'), null);
});

test('the Xite chooses which links to convert and code examples survive', () => {
  const { links } = load().ctx.EpixFrame;
  const literal = ['    ' + copied, '`' + copied + '`', '~~~', copied, '~~~', copied + '&extra=a'].join('\n');
  const input = literal + '\n(' + copied + '). ![photo](' + copied + ')';
  assert.equal(links.portableText(input, accepts), literal + '\n(' + ref + '). ![photo](' + ref + ')');
  assert.equal(links.portableText(input, () => false), input);
  assert.equal(links.portableText(copied + ' ' + copied, accepts, copied.length), copied + ' ' + ref);
  assert.equal(links.portablePaste('Hi x!', 3, 4, copied, accepts), ref);
  assert.equal(links.portablePaste('```\n\n```', 4, 4, copied, accepts), copied);
});

test('delegated paste is scoped, keeps undo and can be uninstalled', () => {
  const { links } = load().ctx.EpixFrame;
  let handler;
  const root = {
    addEventListener(name, fn) { assert.equal(name, 'paste'); handler = fn; },
    removeEventListener(name, fn) { assert.equal(fn, handler); handler = null; }
  };
  const remove = links.installPaste(root, accepts, 'textarea.body');
  const inserted = [];
  const field = { value: 'Hi x!', selectionStart: 3, selectionEnd: 4, setRangeText() { assert.fail(); } };
  field.ownerDocument = { activeElement: field, execCommand(...args) { inserted.push(args); return true; } };
  const event = {
    clipboardData: { getData: () => copied }, target: { closest: () => null },
    preventDefault() { this.defaultPrevented = true; }
  };
  handler(event);
  assert.equal(inserted.length, 0);
  event.target.closest = selector => selector === 'textarea.body' ? field : null;
  handler(event);
  assert.deepEqual(inserted, [['insertText', false, ref]]);
  assert.ok(event.defaultPrevented);
  remove();
  assert.equal(handler, null);
});

test('a connected frame resolves links on its wrapper instead of its isolated content host', () => {
  const origin = 'http://localhost:8222';
  const { frame } = load({
    href: 'http://' + hybrid + '.localhost:8222/?wrapper_nonce=test',
    ancestorOrigins: [origin]
  });
  assert.equal(frame().localUrl(ref), origin + '/' + hybrid + path);
  const proxy = load({href: 'https://blog.content.epix/?wrapper_nonce=test'});
  assert.equal(proxy.frame().localUrl(ref), 'https://' + hybrid + '.epix' + path);
});
