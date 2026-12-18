'use strict';

/**
 * A least-recently-used cache. A Map keeps keys in insertion order, so the first key is the least
 * recently used one.
 */
class LRUCache {
  constructor({ maxSize = 100 } = {}) {
    this.maxSize = maxSize;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  peek(key) {
    return this.map.get(key);
  }

  set(key, value) {
    this.map.set(key, value);
    if (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    return this;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  delete(key) {
    return this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  keys() {
    return [...this.map.keys()].reverse();
  }

  get size() {
    return this.map.size;
  }
}

module.exports = { LRUCache };
