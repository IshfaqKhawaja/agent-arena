'use strict';
const { LRUCache } = require('./lru');

/** Cache the results of a one-argument function. */
function memoize(fn, options) {
  const cache = new LRUCache(options);
  const wrapped = (arg) => {
    if (cache.has(arg)) return cache.get(arg);
    const value = fn(arg);
    cache.set(arg, value);
    return value;
  };
  wrapped.cache = cache;
  return wrapped;
}

module.exports = { memoize };
