'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, flush } = require('./harness.cjs');

const SQL = 'SELECT title FROM post ORDER BY date_added DESC';
const change = (kind = 'file_done', path = 'data/users/alice/posts.json', address = 'hub') =>
  ({ cmd: 'setSiteInfo', params: { address, event: [kind, path] } });

function setup(t) {
  const h = load();
  // Match the page clock to the timers supplied by the harness.
  h.ctx.Date = Date;
  const frame = h.frame();
  h.respond('wrapperGetState', {});
  const visibility = new Set();
  h.ctx.document.addEventListener = (name, fn) => {
    assert.equal(name, 'visibilitychange');
    visibility.add(fn);
  };
  h.ctx.document.removeEventListener = (name, fn) => {
    assert.equal(name, 'visibilitychange');
    visibility.delete(fn);
  };
  const setHidden = hidden => {
    h.ctx.document.hidden = hidden;
    for (const fn of visibility) fn();
  };
  const reads = () => h.sent.filter(msg => msg.cmd === 'dbQuery');
  const reply = rows => h.respond('dbQuery', rows);
  const watch = (...args) => {
    const sub = frame.watchDbQuery(...args);
    t.after(() => sub.unsubscribe());
    return sub;
  };
  return { ...h, frame, reads, reply, watch, setHidden, visibility };
}

test('delivers the initial result, ignores progress and honors the hub filter and origin', t => {
  const h = setup(t);
  const rows = [];
  const hooks = [];
  h.frame.onRequest = cmd => hooks.push(cmd);
  const query = SQL + ' LIMIT :count';
  h.watch(query, { count: 20 }, data => rows.push(data), {
    interval: 0, matches: info => info.address === 'hub'
  });
  assert.deepEqual(h.reads()[0].params, [query, { count: 20 }]);
  assert.equal(h.reads()[0].wrapper_nonce, 'abc123');
  h.reply([]);
  h.deliver(change(), 'https://other.example');
  h.deliver(change('file_done', 'other.json', 'unrelated'));
  h.deliver(change('file_done', 'photo.webp'));
  h.deliver(change('file_failed'));
  h.deliver(change('file_added'));
  h.deliver(change('peers_added'));
  h.deliver({ cmd: 'setSiteInfo', params: {} });
  h.deliver({ cmd: 'setSiteInfo', params: { event: ['file_done', true] } });
  assert.equal(h.reads().length, 1);
  assert.equal(hooks.length, 7);
  for (const event of [change(), change('file_deleted', true), change('updated', true), change('site_done')]) {
    h.deliver(event);
    h.reply([{ title: event.params.event[0] }]);
  }
  assert.equal(h.reads().length, 5);
  assert.deepEqual(rows.map(r => r[0]?.title), [undefined, 'file_done', 'file_deleted', 'updated', 'site_done']);
});

test('takes snapshots before rendering and delivers equal-length edits, removals and forced reads', t => {
  const h = setup(t);
  const rendered = [];
  const sub = h.watch(SQL, rows => {
    rendered.push(rows.map(r => r.title));
    rows.push({ title: 'client annotation' });
  }, { interval: 0 });
  assert.deepEqual(h.reads()[0].params, [SQL]);
  h.reply([{ title: 'old' }]);
  h.deliver(change());
  h.reply([{ title: 'old' }]);
  h.deliver(change());
  h.reply([{ title: 'new' }]);
  h.deliver(change());
  h.reply([]);
  sub.refresh();
  h.reply([]);
  assert.deepEqual(rendered, [['old'], ['new'], [], []]);
});

test('coalesces changes through both the primary read and async dependent reads', async t => {
  const h = setup(t);
  const calls = [];
  const current = [];
  let release;
  let page = 1;
  h.watch(() => 'SELECT ' + page, null, (rows, isCurrent) => {
    calls.push(rows);
    current.push(isCurrent);
    return new Promise(resolve => { release = resolve; });
  }, { interval: 0, distinct: false });
  for (let i = 0; i < 200; i++) h.deliver(change());
  h.reply([{ id: 1 }]);
  for (let i = 0; i < 200; i++) h.deliver(change());
  assert.equal(h.reads().length, 1);
  assert.ok(current[0]());
  page++;
  release();
  await flush();
  assert.equal(h.reads().length, 2);
  assert.deepEqual(h.lastSent('dbQuery').params, ['SELECT 2']);
  h.reply([{ id: 1 }]);
  assert.equal(calls.length, 2, 'comments can change without the primary post changing');
  assert.equal(current[0](), false);
  assert.equal(current[1](), true);
  release();
  await flush();
  assert.equal(h.reads().length, 2);
});

test('bursts have a bounded trailing read and quiet periods do not poll', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const h = setup(t);
  const sub = h.watch(SQL, () => {});
  h.reply([]);
  for (let i = 0; i < 50; i++) h.deliver(change());
  t.mock.timers.tick(299);
  assert.equal(h.reads().length, 1);
  t.mock.timers.tick(1);
  assert.equal(h.reads().length, 2);
  h.reply([]);
  t.mock.timers.tick(600000);
  assert.equal(h.reads().length, 2);
  h.deliver(change());
  assert.equal(h.reads().length, 3);
  h.reply([]);
  h.deliver(change());
  sub.unsubscribe();
  t.mock.timers.tick(300);
  assert.equal(h.reads().length, 3);
});

test('hidden tabs catch up once, even if no file event was delivered', t => {
  const h = setup(t);
  h.setHidden(true);
  const sub = h.watch(SQL, () => {}, { interval: 0 });
  assert.equal(h.reads().length, 0);
  h.setHidden(false);
  h.reply([]);
  h.setHidden(true);
  h.deliver(change());
  h.deliver(change());
  assert.equal(h.reads().length, 1);
  h.setHidden(false);
  h.reply([]);
  h.setHidden(true);
  h.setHidden(false);
  assert.equal(h.reads().length, 3);
  sub.unsubscribe();
  assert.equal(h.visibility.size, 0);
});

test('reconnect forgets lost replies even if the wrapper suppressed the close', t => {
  const h = setup(t);
  const rendered = [];
  let current;
  const sub = h.watch(SQL, (rows, valid) => { rendered.push(rows[0]); current = valid; }, { interval: 0 });
  const old = h.reads()[0].id;
  h.deliver({cmd: 'wrapperOpenedWebsocket'});
  assert.equal(h.reads().length, 2);
  assert.equal(h.frame.waiting_cb[old], undefined);
  h.reply(['new']);
  h.deliver({cmd: 'response', to: old, result: ['stale']});
  assert.deepEqual(rendered, ['new']);
  h.deliver({cmd: 'wrapperClosedWebsocket'});
  assert.equal(current(), false);
  h.deliver(change());
  sub.refresh();
  assert.equal(h.reads().length, 2);
  h.deliver({cmd: 'wrapperOpenedWebsocket'});
  assert.equal(h.reads().length, 3);
  h.reply(['latest']);
  assert.deepEqual(rendered, ['new', 'latest']);
});

test('unsubscribe is idempotent and does not drop another query or bypass subclass row filters', async t => {
  const h = setup(t);
  const cmd = h.frame.cmd.bind(h.frame);
  h.frame.cmd = (name, args, cb) => {
    if (!cb) return cmd(name, args);
    cmd('siteInfo', {}, () => {});
    return cmd(name, args, rows => cb(rows.filter(r => r.allowed)));
  };
  const received = [];
  const a = h.watch(SQL, rows => received.push(rows));
  const b = h.watch(SQL, rows => received.push(rows));
  const one = h.frame.dbQuery(SQL);
  const [first, second, third] = h.reads();
  a.unsubscribe();
  a.unsubscribe();
  a.refresh();
  assert.equal(h.frame.waiting_cb[first.id], undefined);
  assert.ok(h.frame.waiting_cb[second.id]);
  assert.ok(h.frame.waiting_cb[third.id]);
  assert.ok(h.frame.waiting_cb[h.lastSent('siteInfo').id]);
  for (const {id} of h.reads()) {
    h.deliver({cmd: 'response', to: id, result: [{allowed:true}, {allowed:false}]});
  }
  assert.equal((await one).length, 2);
  assert.deepEqual(received, [[{allowed:true}]]);
  b.unsubscribe();
  h.deliver(change());
  h.deliver({cmd: 'wrapperOpenedWebsocket'});
  assert.equal(h.reads().length, 3);
  assert.equal(h.visibility.size, 0);
});

test('timeouts and database errors retry within the limit, retain old rows and recover', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const h = setup(t);
  const errors = [];
  const seen = [];
  const sub = h.watch(SQL, rows => seen.push(rows), {
    interval: 0, retries: 2, retryDelay: n => n * 10, timeout: 50, onError: e => errors.push(e)
  });
  h.reply(['initial']);
  h.deliver(change());
  const lost = h.lastSent('dbQuery').id;
  t.mock.timers.tick(50);
  assert.equal(h.frame.waiting_cb[lost], undefined);
  t.mock.timers.tick(10);
  h.reply({error:'locked'});
  t.mock.timers.tick(20);
  h.reply({error:'busy'});
  assert.equal(h.reads().length, 4);
  assert.deepEqual(errors, [{error:'busy'}]);
  assert.deepEqual(seen, [['initial']]);
  h.deliver(change());
  h.reply(['recovered']);
  assert.deepEqual(seen, [['initial'], ['recovered']]);
  sub.refresh();
  h.reply({error:'locked'});
  sub.unsubscribe();
  t.mock.timers.tick(12000);
  assert.equal(h.reads().length, 6);
});

test('a failed renderer does not consume a change or prevent another subscriber from updating', async t => {
  const h = setup(t);
  const errors = [];
  const seen = [];
  const first = h.watch(SQL, async () => { throw new Error('render'); }, {
    interval: 0, onError: err => errors.push(err.message)
  });
  h.reply([]);
  h.deliver(change());
  await flush();
  assert.equal(h.reads().length, 2);
  assert.deepEqual(errors, ['render']);
  first.unsubscribe();
  h.watch(SQL, rows => seen.push(rows));
  h.reply(['next']);
  assert.deepEqual(seen, [['next']]);
});

test('the writer refreshes after successful local changes even without a file event', async t => {
  const h = setup(t);
  h.watch(SQL, () => {}, { interval: 0 });
  h.reply([]);
  const write = h.frame.fileWrite('data/posts.json', 'e30=');
  h.respond('fileWrite', 'ok');
  assert.equal(await write, 'ok');
  assert.equal(h.reads().length, 2);
  h.reply([]);
  h.frame.cmd('fileDelete', 'data/posts.json', () => {});
  h.respond('fileDelete', {error:'denied'});
  assert.equal(h.reads().length, 2);
});

test('a lost dependent read cannot freeze later updates or finish over a newer delivery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const h = setup(t);
  const errors = [];
  const renders = [];
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  h.watch(SQL, async (rows, current) => {
    if (rows[0] === 'slow') await delayed;
    if (current()) renders.push(rows[0]);
  }, { interval: 0, timeout: 500, onError: e => errors.push(e.message) });
  h.reply(['slow']);
  h.deliver(change());
  t.mock.timers.tick(500);
  assert.deepEqual(errors, ['Row callback timed out']);
  assert.equal(h.reads().length, 2);
  h.reply(['latest']);
  resolve();
  await flush();
  assert.deepEqual(renders, ['latest']);
});

test('a disconnected view starts once on open and drops callbacks on unsubscribe', t => {
  const h = setup(t);
  h.deliver({ cmd: 'wrapperClosedWebsocket' });
  const sub = h.watch(SQL, () => assert.fail('a cancelled read should not be rendered'));
  assert.equal(h.reads().length, 0);
  h.deliver({ cmd: 'wrapperOpenedWebsocket' });
  assert.equal(h.reads().length, 1);
  sub.unsubscribe();
  assert.equal(Object.keys(h.frame.waiting_cb).length, 0);
  h.reply(['late']);
});

test('successful local publication refreshes rows and optional images do not', async t => {
  const h = setup(t);
  h.watch(SQL, () => {}, { interval: 0 });
  h.reply([]);
  const image = h.frame.fileWrite('data/photo.jpg', '');
  h.respond('fileWrite', 'ok');
  await image;
  assert.equal(h.reads().length, 1);
  h.frame.cmd('sitePublish', {inner_path: 'data/users/alice/content.json'}, () => {});
  h.respond('sitePublish', 'ok');
  assert.equal(h.reads().length, 2);
});

test('bad options fail before subscribing and one broken filter cannot block a second watch', t => {
  const h = setup(t);
  assert.throws(() => h.watch(SQL, null), /row callback/);
  assert.throws(() => h.watch(SQL, () => {}, { retries: -1 }), /retry count/);
  assert.equal(h.visibility.size, 0);
  const errors = [];
  h.watch(SQL, () => {}, {
    matches() { throw new Error('bad filter'); },
    onError: error => errors.push(error.message), interval: 0
  });
  h.reply([]);
  const seen = [];
  h.watch(SQL, rows => seen.push(rows), { interval: 0 });
  h.reply([]);
  h.deliver(change());
  h.reply(['next']);
  assert.deepEqual(errors, ['bad filter']);
  assert.deepEqual(seen, [[], ['next']]);
});
