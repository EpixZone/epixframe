'use strict';

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules node tests/playback.browser.cjs
// Generate silent synthetic WebMs in Chromium. The test frame supplies only
// verified catalog responses, never an external media URL.
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const {readFileSync} = require('node:fs');
const {once} = require('node:events');
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, 'playwright') : 'playwright');

async function fixture() {
  async function record(width) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = width / 2;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const chunks = [];
    const recorder = new MediaRecorder(stream, {mimeType:'video/webm;codecs=vp8'});
    recorder.ondataavailable = event => chunks.push(event.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    try {
      recorder.start();
      for (let i = 0; i < 26; i++) {
        ctx.fillStyle = i % 2 ? '#174879' : '#1e5684';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await new Promise(resolve => setTimeout(resolve, 88));
      }
      recorder.stop();
      await done;
      return new Uint8Array(await new Blob(chunks).arrayBuffer());
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  }
  const [original, low] = await Promise.all([record(480), record(240)]);
  const address = 'epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs';
  const primary = 'video/main.webm';
  const other = 'video/low.webm';
  const missing = 'video/missing.webm';
  const vtt = 'text/film.vtt';
  const catalog = 'data/catalog/watch.json';
  const text = new TextEncoder();
  const table = {
    [primary]: original, [other]: low, [missing]: low,
    [vtt]: text.encode('WEBVTT\n\n00:00.000 --> 00:05.000\nOriginal test caption.\n')
  };
  const root = {address, files_optional:{}, files:{}};
  const page = JSON.stringify({video: [{
    title: 'Test clip', video_id: 'clip',
    sources: [{src: primary}, {src: other, label: '120p'}, {src: missing, label: 'Missing'}],
    captions: [{src: vtt, label: 'English', lang: 'en'}]
  }]});
  async function pin(data) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', data), 0, 32);
    return {sha512:Array.from(hash, b => b.toString(16).padStart(2, '0')).join(''), size:data.length};
  }
  root.files[catalog] = await pin(text.encode(page));
  for (const [name, data] of Object.entries(table)) root.files_optional[name] = await pin(data);
  window.reads = [];
  const frame = {
    async siteInfo() { return {}; },
    async corsPermission() { return 'ok'; },
    async cmd(cmd, args) {
      const name = args.inner_path.slice(('cors-' + address + '/').length);
      if (cmd === 'fileTransferStats') return {};
      if (cmd === 'fileNeed') return 'ok';
      if (cmd === 'fileGet') {
        if (name === 'content.json') return JSON.stringify(root);
        if (name === catalog) return page;
        window.reads.push(name);
        return btoa(String.fromCharCode(...table[name]));
      }
      if (cmd === 'optionalFileInfo') return {inner_path:name, ...root.files_optional[name]};
      if (cmd !== 'fileReadRange') throw new Error('Unexpected command');
      window.reads.push(name);
      if (name === missing) throw new Error('Range unavailable');
      return btoa(String.fromCharCode(...table[name].slice(args.offset, args.offset + args.length)));
    }
  };
  const files = EpixFiles.create({frame, links:EpixFrame.links});
  document.body.textContent = 'epix://' + address + '/?Watch/clip';
  files.mount(document.body);
}

async function check(page, streaming) {
  const find = selector => page.locator(selector);
  const player = find('video');
  const captions = find('.ep-subtitles');
  const quality = find('.ep-quality');
  await page.getByRole('button', {name:'Show', exact:true}).click();
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
  await player.evaluate(el => { el.currentTime = 0.5; el.playbackRate = 1.25; });
  await page.waitForFunction(() => !document.querySelector('video').seeking);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), ['video/main.webm']);
  assert.equal(await player.evaluate(el => el.src.includes('/.epix-preview/')), streaming);
  await captions.selectOption({label:'English'});
  await page.waitForFunction(() => document.querySelector('video').textTracks[0]?.cues?.length === 1);
  await quality.selectOption({label:'120p'});
  await page.waitForFunction(() => document.querySelector('video')?.videoWidth === 240 && !document.querySelector('video').seeking);
  const state = await player.evaluate(el => [el.paused, el.playbackRate, el.currentTime, el.textTracks[0].mode]);
  assert.deepEqual(state, [true, 1.25, 0.5, 'showing']);
  await player.evaluate(el => el.play());
  await quality.selectOption({label:'Original'});
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 480 && !document.querySelector('video').paused);
  await player.evaluate(el => el.pause());
  const current = await player.evaluate(el => el.currentTime);
  assert.ok(current >= 0.5);
  await quality.selectOption({label:'Missing'});
  await page.getByText(/peer coverage/).waitFor();
  assert.equal(await quality.inputValue(), '0');
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video?.videoWidth === 480 && !video.seeking;
  });
  assert.ok(Math.abs(await player.evaluate(el => el.currentTime) - current) < 0.01);
  await captions.selectOption({label:'Off'});
  assert.equal(await player.evaluate(el => el.textTracks.length), 0);
  assert.ok(await player.evaluate(el => el.videoWidth === 480 && el.paused));
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
}

async function main() {
  const browser = await chromium.launch();
  const worker = readFileSync(path.join(__dirname, '../extras/lockr-worker.js'));
  const server = http.createServer((req, res) => {
    if (req.url === '/lockr-worker.js') {
      res.writeHead(200, {'Content-Type':'text/javascript'});
      res.end(worker);
    } else {
      res.writeHead(200, {'Content-Type':'text/html'});
      res.end('<!doctype html><body>');
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await Promise.all([false, true].map(async streaming => {
      const page = await browser.newPage({viewport:{width:375,height:760}});
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      const origin = streaming ? 'http://epix-epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs.localhost' : 'http://127.0.0.1';
      await page.goto(origin + ':' + server.address().port + '/');
      page.setDefaultTimeout(6000);
      await page.addStyleTag({path:path.join(__dirname, '../extras/epix-files.css')});
      for (const script of ['epixframe.js', 'epix-files.js']) {
        await page.addScriptTag({path:path.join(__dirname, '../dist', script)});
      }
      await page.evaluate(fixture);
      try {
        await check(page, streaming);
      } catch (error) {
        console.error(errors, await page.evaluate(() => [document.body.innerText, window.reads,
          document.querySelector('video')?.duration, document.querySelector('video')?.currentTime]));
        throw error;
      }
      assert.deepEqual(errors, []);
    }));
    console.log('Chromium verified on-demand captions, quality switching, playback state and unavailable alternatives.');
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
