'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {EpixFrame} = require('../dist/' + (process.env.EPIXFRAME_BUILD || 'epixframe.js'));
const address = 'epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n';
const other = 'epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs';
const bytes = Buffer.from('a small test asset');
const digest = createHash('sha512').update(bytes).digest('hex').slice(0, 64);
const url = 'epix://' + address + '/vendor/viewer.js?sha512=' + digest;

function frame(cmd) {
  return Object.assign(Object.create(EpixFrame.prototype), {cmd});
}

test('startup only waits for required Xites and never asks twice for one download', async () => {
  const requests = [];
  const client = frame(async (name, params) => {
    if (name === 'siteInfo') return {content: {prerequisites: [{address, required: true}, {address: other, required: false}]}};
    requests.push([name, params]);
    return {address, status: requests.length === 1 ? 'downloading' : 'ready'};
  });
  await client.ensurePrerequisites();
  assert.deepEqual(requests, [
    ['xitePrerequisite', {address, download: true}],
    ['xitePrerequisite', {address, download: false}]
  ]);
});

test('declining, mismatched responses and cancellation stop the startup gate', async () => {
  const calls = [];
  const client = frame(async (name, params) => {
    calls.push(params);
    return {address, status: 'declined'};
  });
  await assert.rejects(client.ensurePrerequisite(address), /declined/);
  await assert.rejects(client.xitePrerequisite(other), /Invalid prerequisite status/);
  await assert.rejects(client.ensurePrerequisite('invalid'), /Invalid prerequisite address/);
  await assert.rejects(client.ensurePrerequisite(address, AbortSignal.abort()), {name:'AbortError'});
  assert.deepEqual(calls, [{address, download: true}, {address:other, download:false}]);
});

test('shared assets require a pin and read only the installed bytes', async () => {
  const calls = [];
  const client = frame(async (name, params) => {
    calls.push([name, params]);
    return bytes.toString('base64');
  });
  for (const invalid of [url.split('?')[0], url + '&x=1', url.replace('vendor', '..'), url.replace('.js', '.html')]) {
    await assert.rejects(client.sharedAssetGet(invalid), /pinned public asset/);
  }
  await assert.rejects(client.loadSharedScript(url.replace('.js', '.css')), /JavaScript/);
  assert.deepEqual(calls, []);
  assert.deepEqual([...await client.sharedAssetGet(url)], [...bytes]);
  assert.deepEqual(calls, [['sharedAssetGet', {url}]]);
  await assert.rejects(client.sharedAssetGet(url.replace(digest, 'a'.repeat(64))), /revision/);
});
