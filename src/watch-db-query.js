// Watch existing dbQuery results using the wrapper's scoped siteChanged events.
// Each subscription keeps one active read and one pending invalidation.
export function watchDbQuery(frame, query, params, onRows, options = {}) {
  if (typeof params === 'function') {
    options = onRows ?? {};
    onRows = params;
    params = null;
  }
  if (typeof onRows !== 'function') throw new TypeError('Expected a row callback');
  if (typeof query !== 'string' && typeof query !== 'function') throw new TypeError('Expected a SQL query');
  const {
    matches, distinct = true, interval = 300, retries = 2,
    retryDelay = attempt => 500 * attempt,
    timeout = 60000, onError = error => console.error('watchDbQuery', error)
  } = options;

  if (!Number.isFinite(interval) || interval < 0 || !Number.isFinite(timeout) || timeout < 0 ||
      !Number.isSafeInteger(retries) || retries < 0) {
    throw new RangeError('Invalid watch timing or retry count');
  }

  let stopped = false;
  let pending = false;
  let forced = false;
  let nextRead = 0;
  let scheduled;
  let active;
  let delivery = 0;
  let lastRows;
  const page = typeof document === 'undefined' ? null : document;

  function report(error) {
    try {
      onError(error);
    } catch (err) {
      console.error('watchDbQuery error handler', err);
    }
  }

  function schedule(attempt = 0, delay = 0) {
    if (stopped || active || frame._socketClosed || page?.hidden) return;
    if (!forced) delay = Math.max(delay, nextRead - Date.now());
    if (delay <= 0) {
      read(attempt);
    } else if (scheduled == null) {
      scheduled = setTimeout(() => {
        scheduled = undefined;
        schedule(attempt);
      }, delay);
    }
  }

  function invalidate(force = false) {
    if (stopped) return;
    pending = true;
    if (force) {
      forced = true;
      clearTimeout(scheduled);
      scheduled = undefined;
    }
    if (scheduled == null) schedule();
  }

  function read(attempt) {
    const run = { force: forced };
    active = run;
    pending = forced = false;
    nextRead = Date.now() + interval;
    try {
      const sql = typeof query === 'function' ? query() : query;
      if (typeof sql !== 'string') throw new TypeError('Expected a SQL string');
      const args = params == null ? [sql] : [sql, params];
      if (timeout > 0) {
        run.timer = setTimeout(() => {
          run.cancel?.();
          received(run, attempt, { error: 'dbQuery timed out' });
        }, timeout);
        run.timer?.unref?.();
      }
      run.cancel = frame._watchDbRead(args, rows => received(run, attempt, rows));
    } catch (error) {
      finish(run, error);
    }
  }

  function retryRead(run, attempt, error) {
    if (attempt >= retries) return finish(run, error ?? new Error('Invalid dbQuery response'));
    active = undefined;
    forced ||= run.force;
    try {
      const delay = retryDelay(attempt + 1);
      if (!Number.isFinite(delay) || delay < 0) throw new RangeError('Invalid retry delay');
      schedule(attempt + 1, delay);
    } catch (err) {
      report(err);
    }
  }

  function received(run, attempt, rows) {
    if (active !== run) return;
    clearTimeout(run.timer);
    if (!Array.isArray(rows)) return retryRead(run, attempt, rows);
    try {
      // Take the snapshot before the renderer annotates rows in place.
      const snapshot = distinct ? JSON.stringify(rows) : undefined;
      if (distinct && !run.force && lastRows === snapshot) return finish(run);
      const version = ++delivery;
      const result = onRows(rows, () => version === delivery);
      const rendered = () => {
        if (active === run) lastRows = snapshot;
        finish(run);
      };
      if (typeof result?.then === 'function') {
        // A dependent query can also lose its reply. Do not let one
        // unfinished renderer permanently block the next notification.
        if (timeout > 0) {
          run.timer = setTimeout(() => finish(run, new Error('Row callback timed out')), timeout);
          run.timer?.unref?.();
        }
        Promise.resolve(result).then(rendered, error => finish(run, error));
      } else {
        rendered();
      }
    } catch (error) {
      finish(run, error);
    }
  }

  function finish(run, error) {
    if (active !== run) return;
    clearTimeout(run.timer);
    active = undefined;
    if (error != null) {
      ++delivery;
      lastRows = undefined;
      report(error);
    }
    if (pending) schedule();
  }

  function reset() {
    // Retire any deferred work attached to a lost socket. Deliver the
    // first snapshot on its replacement even when the same rows come back.
    ++delivery;
    lastRows = undefined;
    clearTimeout(scheduled);
    scheduled = undefined;
    clearTimeout(active?.timer);
    active?.cancel?.();
    active = undefined;
    nextRead = 0;
  }

  function changed(info) {
    const [kind, path] = Array.isArray(info?.event) ? info.event : [];
    if (kind === 'file_done') {
      if (typeof path !== 'string' || !path.endsWith('.json')) return;
    } else if (kind !== 'file_deleted' && kind !== 'updated' && kind !== 'site_done') {
      return;
    }
    try {
      if (!matches || matches(info)) invalidate();
    } catch (error) {
      report(error);
    }
  }

  function visible() {
    if (!page.hidden) invalidate();
  }

  const watch = { changed, invalidate, reset };
  frame._dbWatches.add(watch);
  page?.addEventListener?.('visibilitychange', visible);
  invalidate();
  return {
    refresh() { invalidate(true); },
    unsubscribe() {
      if (stopped) return;
      stopped = true;
      reset();
      frame._dbWatches.delete(watch);
      page?.removeEventListener?.('visibilitychange', visible);
    }
  };
}
