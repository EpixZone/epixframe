// Legacy Lockr files have one path per 1 MiB object. Named public files
// have one path with a finer-grained EDX chunk map.
const MiB = 1024 * 1024;
const validMap = /^[hpdq.]{1,300}$/;

export function playbackOffset(player, size) {
  const fraction = player.currentTime / player.duration;
  return Number.isFinite(fraction) ? Math.max(0, Math.min(size - 1, Math.floor(size * fraction))) : 0;
}

export function localObjects(entries, size) {
  const files = new Map(entries?.filter(e => e?.is_dir === false).map(e => [e.name, e.size]));
  return Array.from({length: Math.ceil(size / MiB)}, (_, i) =>
    files.get(i + ".bin") === Math.min(MiB, size - i * MiB) ? "h" : ".");
}

function reportedMap(stats) {
  const map = stats?.chunks?.map;
  return typeof map === "string" && validMap.test(map) ? map : "";
}

export class MediaTransfer {
  delivered = 0;
  reads = 0;

  constructor({size, path, objects, objectOverhead = 0, request, signal}) {
    this.size = size;
    this.path = path;
    this.objects = objects;
    this.objectOverhead = objectOverhead;
    this.request = request;
    this.signal = signal;
    this.pending = new Map();
    this.held = objects || ["."];
    this.started = performance.now();
    this.changed = () => {};
  }

  // The reader serializes actual object reads. Track pending ranges as soon
  // as they arrive, including a range that straddles an object boundary.
  queue(start, end) {
    if (!this.objects) return;
    for (let i = Math.floor(start / MiB); i * MiB < end; i++) {
      this.pending.set(i, (this.pending.get(i) || 0) + 1);
    }
    this.changed();
  }

  begin(index, offset) {
    this.loading = index;
    this.requested = offset;
    this.changed();
  }

  verified(index) {
    this.held[index] = "h";
    this.loading = undefined;
    this.changed();
  }

  served(start, end) {
    this.delivered += end - start;
    this.reads++;
    if (!this.objects) this.loading = undefined;
    if (this.objects) {
      for (let i = Math.floor(start / MiB); i * MiB < end; i++) {
        const left = this.pending.get(i) - 1;
        if (left > 0) this.pending.set(i, left);
        else this.pending.delete(i);
      }
    }
    this.changed();
  }

  get complete() {
    return this.held.every(value => value === "h");
  }

  target(offset) {
    if (!this.objects) {
      const cursor = this.loading === undefined ? offset : this.requested ?? offset;
      return {index: 0, path: this.path, offset: cursor};
    }
    const index = this.loading ?? Math.floor(offset / MiB);
    const length = Math.min(MiB, this.size - index * MiB);
    return {index, path: this.path + index + ".bin", offset: Math.max(0, Math.min(length - 1, offset - index * MiB))};
  }

  // Query only the active path. Stats are optional, untrusted diagnostics.
  // A response for a previous seek cannot replace the current object's data.
  async sample(offset) {
    if (this.signal.aborted || this.sampling) return;
    const target = this.target(offset());
    this.sampling = true;
    try {
      const result = await this.request("fileTransferStats", {inner_path: target.path, offset: target.offset});
      if (!this.signal.aborted && target.index === this.target(offset()).index) {
        this.sampledIndex = target.index;
        this.sampledOffset = target.offset;
        this.stats = result && typeof result === "object" ? result : null;
      }
    } catch {
      this.stats = null;
    } finally {
      this.sampling = false;
    }
  }

  snapshot(offset) {
    const index = this.target(offset).index;
    const stats = this.sampledIndex === index ? this.stats : null;
    const common = {stats, index, size: this.size, complete: this.complete, sampledOffset: this.sampledOffset};
    if (!this.objects) {
      const raw = reportedMap(stats);
      const fallback = this.loading === 0 ? "d" : ".";
      const map = this.complete ? "h".repeat(raw.length || 1) : raw || fallback;
      const have = this.complete ? this.size : Math.min(this.size, Math.max(0, Number(stats?.have) || 0));
      const total = stats?.chunks?.groups;
      const groups = raw && Number.isSafeInteger(total) && total >= map.length ? total : null;
      return {...common, map, have, groups, ahead: this.complete ? this.size - offset : stats?.have_ahead};
    }
    let have = 0;
    let ahead = 0;
    const map = this.held.map((state, i) => {
      if (state === "h") {
        const start = i * MiB;
        const end = Math.min(start + MiB, this.size);
        have += end - start;
        if (start <= offset + ahead && end > offset) ahead = end - offset;
        return state;
      }
      if (i === this.loading) return "d";
      return this.pending.has(i) ? "q" : ".";
    }).join("");
    // The node reports a peer's inventory for just the requested object.
    // A sealed object includes its own nonce and authentication tag.
    const chunkSize = Math.min(MiB, this.size - index * MiB) + this.objectOverhead;
    return {...common, map, have, ahead, groups: map.length, chunkSize};
  }
}
