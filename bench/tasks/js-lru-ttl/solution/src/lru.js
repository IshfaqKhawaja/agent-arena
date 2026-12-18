'use strict';

const validTtl = (t) => t === Infinity || (typeof t === 'number' && Number.isFinite(t) && t > 0);

/**
 * A least-recently-used cache with per-entry time-to-live and a size budget. The Map keeps entries
 * from least to most recently used.
 */
class LRUCache {
  constructor({ maxSize, ttl = Infinity, sizeOf = () => 1, now = Date.now, onEvict } = {}) {
    if (typeof maxSize !== 'number' || !Number.isFinite(maxSize) || maxSize <= 0) throw new TypeError('maxSize must be a positive number');
    if (!validTtl(ttl)) throw new TypeError('ttl must be a positive number or Infinity');
    this.maxSize = maxSize;
    this.ttl = ttl;
    this.sizeOf = sizeOf;
    this.now = now;
    this.onEvict = onEvict;
    this.map = new Map();
    this.total = 0;
    /** Loads in flight, by key. */
    this.loading = new Map();
  }

  _remove(key, entry, reason) {
    this.map.delete(key);
    this.total -= entry.size;
    if (this.onEvict) this.onEvict(key, entry.value, reason);
  }

  _expired(entry) {
    return this.now() >= entry.expiresAt;
  }

  /** The live entry for key, or undefined; an expired one is removed on the way. */
  _live(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this._expired(entry)) {
      this._remove(key, entry, 'expired');
      return undefined;
    }
    return entry;
  }

  get(key) {
    const entry = this._live(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  peek(key) {
    const entry = this._live(key);
    return entry ? entry.value : undefined;
  }

  has(key) {
    return this._live(key) !== undefined;
  }

  set(key, value, { ttl = this.ttl } = {}) {
    if (!validTtl(ttl)) throw new TypeError('ttl must be a positive number or Infinity');
    const size = this.sizeOf(value, key);
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) throw new TypeError('size must be a positive number');
    if (size > this.maxSize) return false;
    this.loading.delete(key);
    const old = this.map.get(key);
    if (old) this._remove(key, old, this._expired(old) ? 'expired' : 'replaced');
    this.map.set(key, { value, size, expiresAt: this.now() + ttl });
    this.total += size;
    if (this.total > this.maxSize) {
      this.purgeStale();
      for (const [k, entry] of this.map) {
        if (this.total <= this.maxSize) break;
        this._remove(k, entry, 'evicted');
      }
    }
    return true;
  }

  delete(key) {
    this.loading.delete(key);
    const entry = this.map.get(key);
    if (!entry) return false;
    const expired = this._expired(entry);
    this._remove(key, entry, expired ? 'expired' : 'deleted');
    return !expired;
  }

  purgeStale() {
    let n = 0;
    for (const [k, entry] of [...this.map]) {
      if (this._expired(entry)) {
        this._remove(k, entry, 'expired');
        n++;
      }
    }
    return n;
  }

  clear() {
    this.loading.clear();
    for (const [k, entry] of [...this.map]) this._remove(k, entry, this._expired(entry) ? 'expired' : 'deleted');
  }

  /** The live value for key, or else the value `loader(key)` produces, stored once it arrives. */
  fetch(key, loader, { ttl } = {}) {
    const entry = this._live(key);
    if (entry) {
      this.map.delete(key);
      this.map.set(key, entry);
      return Promise.resolve(entry.value);
    }
    const pending = this.loading.get(key);
    if (pending) return pending.promise;
    const load = {};
    this.loading.set(key, load);
    load.promise = (async () => {
      let value;
      try {
        value = await loader(key);
      } catch (e) {
        if (this.loading.get(key) === load) this.loading.delete(key);
        throw e;
      }
      if (this.loading.get(key) === load) {
        this.loading.delete(key);
        this.set(key, value, ttl === undefined ? {} : { ttl });
      }
      return value;
    })();
    return load.promise;
  }

  keys() {
    this.purgeStale();
    return [...this.map.keys()].reverse();
  }

  get size() {
    return this.total;
  }
}

module.exports = { LRUCache };
