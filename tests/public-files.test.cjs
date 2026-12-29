'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./harness.cjs');

const legacy = 'epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs';
const hybrid = 'epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n';
const slot = {address: hybrid, directory: 'al-ice.epix', filename: 'notes_2.pdf'};
const sha512 = 'beef'.repeat(16);
const url = 'epix://' + hybrid + '/data/users/al-ice.epix/notes_2.pdf?sha512=' + sha512;

test('any Xite can parse a pinned public file without starting a frame', () => {
  const {ctx, sent} = load();
  const {parsePublicFile} = ctx.EpixFrame.links;
  assert.deepEqual({...parsePublicFile(url)}, {...slot, sha512});
  const name = 'a'.repeat(64) + '.epix';
  const filename = 'b'.repeat(64);
  const longest = url.replace(hybrid, legacy).replace(slot.directory, name).replace(slot.filename, filename);
  assert.deepEqual({...parsePublicFile(longest)}, {address: legacy, directory: name, filename, sha512});
  assert.equal(parsePublicFile(url.replace(slot.directory, 'a.epix')).directory, 'a.epix');
  assert.equal(sent.length, 0);
});

test('invalid slot paths, addresses and pins never reach the node', async () => {
  const h = load();
  const frame = h.frame();
  const before = h.sent.length;
  const invalid = [
    null, url.replace('epix://', 'https://'), url.replace(hybrid, hybrid.slice(0, -1) + 'q'),
    url.replace(slot.directory, 'a'.repeat(65) + '.epix'), url.replace(slot.directory, 'x-.epix'),
    url.replace(slot.directory, '-x.epix'), url.replace(slot.directory, 'x.EPIX'),
    url.replace(slot.filename, 'content.json'), url.replace(slot.filename, '1.png'),
    url.replace(slot.filename, 'a'.repeat(65)), url.replace(slot.filename, '../notes.pdf'),
    url.replace(slot.filename, 'files/notes.pdf'), url.replace(slot.filename, 'note%2Epdf'),
    url.replace(sha512, sha512.toUpperCase()), url.slice(0, -1), url + '&key=other', url + '#link'
  ];
  for (const href of invalid) {
    assert.equal(h.ctx.EpixFrame.links.parsePublicFile(href), null);
    await assert.rejects(frame.publicFileGet(href), /Invalid public file reference/);
  }
  await assert.rejects(frame.publicFileGet(url, {prepare_only: 1}), /Invalid prepare_only/);
  await assert.rejects(frame.corsPermission([hybrid, legacy]), /Invalid Xite address/);
  assert.equal(h.sent.length, before);
});

test('reads preserve the exact pin and permission is requested separately', async () => {
  const h = load();
  const frame = h.frame();
  const denied = frame.publicFileGet(url);
  assert.deepEqual(h.lastSent('publicFileGet').params, {url});
  h.respond('publicFileGet', {error: 'Permission denied'});
  await assert.rejects(denied, {error: 'Permission denied'});
  assert.equal(h.lastSent('corsPermission'), undefined);

  const grant = frame.corsPermission(hybrid);
  assert.deepEqual(h.lastSent('corsPermission').params, [hybrid]);
  h.respond('corsPermission', 'ok');
  assert.equal(await grant, 'ok');

  const read = frame.publicFileGet(url);
  h.respond('publicFileGet', 'AQI=');
  assert.equal(await read, 'AQI=');
  const prepare = frame.publicFileGet(url, {prepare_only: true, url: 'ignored'});
  assert.deepEqual(h.lastSent('publicFileGet').params, {url, prepare_only: true});
  h.respond('publicFileGet', true);
  assert.equal(await prepare, true);
});

test('publication forwards only a valid slot and at most 256 KiB of file bytes', async () => {
  const h = load();
  const frame = h.frame();
  const before = h.sent.length;
  const limit = 256 * 1024;
  for (const content_base64 of ['', 'wrong!', 'AB=C', Buffer.alloc(limit + 1).toString('base64')]) {
    await assert.rejects(frame.publicFilePublish({...slot, content_base64}), /base64/);
  }
  const request = {...slot, content_base64: Buffer.alloc(limit).toString('base64')};
  await assert.rejects(frame.publicFilePublish({...request, filename: 'content.json'}), /Invalid public file slot/);
  assert.equal(h.sent.length, before);
  const publish = frame.publicFilePublish({...request, extra: 'ignored'});
  assert.deepEqual(h.lastSent('publicFilePublish').params, request);
  const reply = {url, published: true, peers: 2};
  h.respond('publicFilePublish', reply);
  assert.deepEqual(await publish, reply);
  assert.equal(h.lastSent('corsPermission'), undefined);
});
