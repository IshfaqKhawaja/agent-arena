'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LRUCache } = require('../src/lru');

/** A cache with a fake clock and a log of onEvict calls. */
function make(opts = {}) {
  const clock = { t: 1000 };
  const log = [];
  const cache = new LRUCache({ now: () => clock.t, onEvict: (k, v, r) => log.push([k, v, r]), ...opts });
  return { cache, clock, log };
}

test('constructor rejects a bad maxSize or ttl', () => {
  assert.throws(() => new LRUCache({}), TypeError);
  assert.throws(() => new LRUCache({ maxSize: 0 }), TypeError);
  assert.throws(() => new LRUCache({ maxSize: -3 }), TypeError);
  assert.throws(() => new LRUCache({ maxSize: 3, ttl: 0 }), TypeError);
  assert.throws(() => new LRUCache({ maxSize: 3, ttl: NaN }), TypeError);
  assert.doesNotThrow(() => new LRUCache({ maxSize: 3, ttl: Infinity }));
});

test('setting an existing key makes it most recently used', () => {
  const { cache } = make({ maxSize: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('a', 10);
  cache.set('c', 3);
  assert.deepStrictEqual(cache.keys(), ['c', 'a']);
  assert.strictEqual(cache.get('a'), 10);
});

test('has and peek do not change recency', () => {
  const { cache } = make({ maxSize: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.strictEqual(cache.has('a'), true);
  assert.strictEqual(cache.peek('a'), 1);
  cache.set('c', 3);
  assert.strictEqual(cache.has('a'), false);
  assert.deepStrictEqual(cache.keys(), ['c', 'b']);
});

test('has is true for a stored undefined or falsy value', () => {
  const { cache } = make({ maxSize: 5 });
  cache.set('u', undefined);
  cache.set('z', 0);
  assert.strictEqual(cache.has('u'), true);
  assert.strictEqual(cache.has('z'), true);
  assert.strictEqual(cache.has('nope'), false);
});

test('an entry expires exactly when ttl has passed', () => {
  const { cache, clock } = make({ maxSize: 5, ttl: 100 });
  cache.set('a', 1);
  clock.t += 99;
  assert.strictEqual(cache.get('a'), 1);
  clock.t += 1;
  assert.strictEqual(cache.get('a'), undefined);
});

test('per-entry ttl overrides the default; Infinity never expires', () => {
  const { cache, clock } = make({ maxSize: 5, ttl: 100 });
  cache.set('short', 1, { ttl: 10 });
  cache.set('forever', 2, { ttl: Infinity });
  cache.set('normal', 3);
  clock.t += 50;
  assert.strictEqual(cache.has('short'), false);
  assert.strictEqual(cache.has('normal'), true);
  clock.t += 1e9;
  assert.strictEqual(cache.has('forever'), true);
  assert.strictEqual(cache.has('normal'), false);
});

test('reading does not extend the lifetime; set restarts it', () => {
  const { cache, clock } = make({ maxSize: 5, ttl: 100 });
  cache.set('a', 1);
  clock.t += 60;
  cache.get('a');
  clock.t += 60;
  assert.strictEqual(cache.get('a'), undefined);
  cache.set('b', 1);
  clock.t += 60;
  cache.set('b', 2);
  clock.t += 60;
  assert.strictEqual(cache.get('b'), 2);
});

test('get, peek and has remove an expired entry and report it as expired', () => {
  const { cache, clock, log } = make({ maxSize: 5, ttl: 10 });
  cache.set('a', 'A');
  cache.set('b', 'B');
  cache.set('c', 'C');
  clock.t += 10;
  assert.strictEqual(cache.get('a'), undefined);
  assert.strictEqual(cache.peek('b'), undefined);
  assert.strictEqual(cache.has('c'), false);
  assert.deepStrictEqual(log, [['a', 'A', 'expired'], ['b', 'B', 'expired'], ['c', 'C', 'expired']]);
  assert.strictEqual(cache.size, 0);
});

test('delete reports deleted for a live entry and expired for an expired one', () => {
  const { cache, clock, log } = make({ maxSize: 5 });
  cache.set('a', 1);
  cache.set('b', 2, { ttl: 5 });
  assert.strictEqual(cache.delete('a'), true);
  clock.t += 5;
  assert.strictEqual(cache.delete('b'), false);
  assert.strictEqual(cache.delete('missing'), false);
  assert.deepStrictEqual(log, [['a', 1, 'deleted'], ['b', 2, 'expired']]);
});

test('eviction removes least recently used entries and reports them', () => {
  const { cache, log } = make({ maxSize: 3 });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  cache.get('a');
  cache.set('d', 4);
  assert.deepStrictEqual(log, [['b', 2, 'evicted']]);
  assert.deepStrictEqual(cache.keys(), ['d', 'a', 'c']);
});

test('entry sizes come from sizeOf and several entries may be evicted for one set', () => {
  const { cache, log } = make({ maxSize: 10, sizeOf: (v) => v.length });
  cache.set('a', 'xxxx');
  cache.set('b', 'xxxx');
  cache.set('c', 'xx');
  assert.strictEqual(cache.size, 10);
  cache.set('d', 'xxxxxxx');
  assert.deepStrictEqual(log, [['a', 'xxxx', 'evicted'], ['b', 'xxxx', 'evicted']]);
  assert.strictEqual(cache.size, 9);
  const seen = [];
  const c2 = new LRUCache({ maxSize: 10, sizeOf: (v, k) => (seen.push([v, k]), 1) });
  c2.set('k', 'v');
  assert.deepStrictEqual(seen, [['v', 'k']]);
});

test('expired entries are removed before any live entry is evicted', () => {
  const { cache, clock, log } = make({ maxSize: 3 });
  cache.set('b', 'B');
  cache.set('c', 'C');
  cache.set('a', 'A', { ttl: 50 });
  clock.t += 100;
  cache.set('d', 'D');
  assert.deepStrictEqual(log, [['a', 'A', 'expired']]);
  assert.deepStrictEqual(cache.keys(), ['d', 'c', 'b']);
});

test('when making room, all expired entries go (least recent first), then live ones as needed', () => {
  const { cache, clock, log } = make({ maxSize: 4, sizeOf: (v) => v.n });
  cache.set('e1', { n: 1 }, { ttl: 10 });
  cache.set('live1', { n: 1 });
  cache.set('e2', { n: 1 }, { ttl: 10 });
  cache.set('live2', { n: 1 });
  clock.t += 10;
  cache.set('big', { n: 3 });
  assert.deepStrictEqual(log.map(([k, , r]) => [k, r]), [['e1', 'expired'], ['e2', 'expired'], ['live1', 'evicted']]);
  assert.deepStrictEqual(cache.keys(), ['big', 'live2']);
});

test('set does not remove expired entries when there is room', () => {
  const { cache, clock, log } = make({ maxSize: 10 });
  cache.set('a', 1, { ttl: 10 });
  clock.t += 20;
  cache.set('b', 2);
  assert.deepStrictEqual(log, []);
  assert.strictEqual(cache.size, 2);
});

test('size counts expired entries until they are removed', () => {
  const { cache, clock } = make({ maxSize: 10, sizeOf: () => 2 });
  cache.set('a', 1, { ttl: 10 });
  cache.set('b', 1);
  clock.t += 10;
  assert.strictEqual(cache.size, 4);
  cache.has('a');
  assert.strictEqual(cache.size, 2);
});

test('replacing a live entry reports replaced before any eviction', () => {
  const { cache, log } = make({ maxSize: 4, sizeOf: (v) => v.length });
  cache.set('a', 'x');
  cache.set('b', 'xx');
  cache.set('c', 'x');
  cache.set('a', 'xxx');
  assert.deepStrictEqual(log, [['a', 'x', 'replaced'], ['b', 'xx', 'evicted']]);
  assert.deepStrictEqual(cache.keys(), ['a', 'c']);
  assert.strictEqual(cache.size, 4);
  // the same value again is still a replacement
  log.length = 0;
  cache.set('c', 'x');
  assert.deepStrictEqual(log, [['c', 'x', 'replaced']]);
});

test('replacing an expired entry reports expired', () => {
  const { cache, clock, log } = make({ maxSize: 4, ttl: 10 });
  cache.set('a', 1);
  clock.t += 10;
  cache.set('a', 2);
  assert.deepStrictEqual(log, [['a', 1, 'expired']]);
  assert.strictEqual(cache.get('a'), 2);
});

test('an item larger than maxSize is rejected and changes nothing', () => {
  const { cache, log } = make({ maxSize: 5, sizeOf: (v) => v.length });
  assert.strictEqual(cache.set('a', 'xx'), true);
  cache.set('b', 'xx');
  assert.strictEqual(cache.set('a', 'xxxxxx'), false);
  assert.strictEqual(cache.set('z', 'xxxxxx'), false);
  assert.deepStrictEqual(log, []);
  assert.strictEqual(cache.peek('a'), 'xx');
  assert.strictEqual(cache.has('z'), false);
  assert.deepStrictEqual(cache.keys(), ['b', 'a']);
  assert.strictEqual(cache.size, 4);
});

test('an item exactly maxSize is accepted and evicts everything else', () => {
  const { cache, log } = make({ maxSize: 5, sizeOf: (v) => v.length });
  cache.set('a', 'xx');
  assert.strictEqual(cache.set('b', 'xxxxx'), true);
  assert.deepStrictEqual(log, [['a', 'xx', 'evicted']]);
});

test('a bad size or ttl throws a TypeError and changes nothing', () => {
  const { cache, log } = make({ maxSize: 5, sizeOf: (v) => v });
  cache.set('a', 1);
  assert.throws(() => cache.set('a', 0), TypeError);
  assert.throws(() => cache.set('b', NaN), TypeError);
  assert.throws(() => cache.set('c', -1), TypeError);
  assert.throws(() => cache.set('a', 2, { ttl: 0 }), TypeError);
  assert.throws(() => cache.set('a', 2, { ttl: -5 }), TypeError);
  assert.deepStrictEqual(log, []);
  assert.strictEqual(cache.peek('a'), 1);
  assert.deepStrictEqual(cache.keys(), ['a']);
});

test('keys lists live keys from most to least recently used and removes expired ones', () => {
  const { cache, clock, log } = make({ maxSize: 10 });
  cache.set('a', 1);
  cache.set('b', 2, { ttl: 5 });
  cache.set('c', 3);
  cache.set('d', 4, { ttl: 5 });
  cache.get('a');
  clock.t += 5;
  assert.deepStrictEqual(cache.keys(), ['a', 'c']);
  assert.deepStrictEqual(log, [['b', 2, 'expired'], ['d', 4, 'expired']]);
  // purgeStale does the same and returns how many it removed
  cache.set('e', 5, { ttl: 5 });
  cache.set('f', 6, { ttl: 5 });
  clock.t += 5;
  log.length = 0;
  assert.strictEqual(cache.purgeStale(), 2);
  assert.deepStrictEqual(log.map((e) => e[0]), ['e', 'f']);
  assert.strictEqual(cache.purgeStale(), 0);
});

test('clear reports every entry, least recently used first', () => {
  const { cache, clock, log } = make({ maxSize: 10 });
  cache.set('a', 1);
  cache.set('b', 2, { ttl: 5 });
  cache.set('c', 3);
  cache.get('a');
  clock.t += 5;
  cache.clear();
  assert.deepStrictEqual(log, [['b', 2, 'expired'], ['c', 3, 'deleted'], ['a', 1, 'deleted']]);
  assert.strictEqual(cache.size, 0);
  assert.deepStrictEqual(cache.keys(), []);
});

test('onEvict runs after the entry is gone from the cache', () => {
  let seen;
  const clock = { t: 0 };
  const cache = new LRUCache({ maxSize: 1, now: () => clock.t, onEvict: (k) => (seen = [k, cache.peek(k), cache.size]) });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.deepStrictEqual(seen, ['a', undefined, 1]);
});

/** A promise with its resolve and reject exposed. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

test('fetch loads once for concurrent callers and stores the value', async () => {
  const { cache } = make({ maxSize: 5 });
  const d = deferred();
  let calls = 0;
  const loader = (k) => (calls++, assert.strictEqual(k, 'a'), d.promise);
  const p1 = cache.fetch('a', loader);
  const p2 = cache.fetch('a', loader);
  assert.strictEqual(p1, p2);
  assert.strictEqual(calls, 1);
  d.resolve('A');
  assert.strictEqual(await p1, 'A');
  assert.strictEqual(cache.get('a'), 'A');
  assert.strictEqual(await cache.fetch('a', loader), 'A');
  assert.strictEqual(calls, 1);
});

test('fetch returns a live value without loading and marks it most recently used', async () => {
  const { cache } = make({ maxSize: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  let calls = 0;
  assert.strictEqual(await cache.fetch('a', () => (calls++, 99)), 1);
  assert.strictEqual(calls, 0);
  cache.set('c', 3);
  assert.deepStrictEqual(cache.keys(), ['c', 'a']);
});

test('a failed load is not stored and the next fetch loads again', async () => {
  const { cache } = make({ maxSize: 5 });
  await assert.rejects(cache.fetch('a', async () => { throw new Error('boom'); }), /boom/);
  assert.strictEqual(cache.has('a'), false);
  let p;
  assert.doesNotThrow(() => { p = cache.fetch('a', () => { throw new Error('sync boom'); }); });
  await assert.rejects(p, /sync boom/);
  assert.strictEqual(await cache.fetch('a', () => 'ok'), 'ok');
  assert.strictEqual(cache.get('a'), 'ok');
});

test('a set during a load wins; the load still resolves with what it loaded', async () => {
  const { cache } = make({ maxSize: 5 });
  const d = deferred();
  const p = cache.fetch('a', () => d.promise);
  cache.set('a', 'manual');
  d.resolve('loaded');
  assert.strictEqual(await p, 'loaded');
  assert.strictEqual(cache.get('a'), 'manual');
});

test('a delete during a load cancels it, and a later fetch starts a new load', async () => {
  const { cache } = make({ maxSize: 5 });
  const d1 = deferred();
  const d2 = deferred();
  let calls = 0;
  const p1 = cache.fetch('a', () => (calls++, d1.promise));
  assert.strictEqual(cache.delete('a'), false);
  const p2 = cache.fetch('a', () => (calls++, d2.promise));
  assert.notStrictEqual(p1, p2);
  assert.strictEqual(calls, 2);
  d1.resolve('first');
  assert.strictEqual(await p1, 'first');
  assert.strictEqual(cache.has('a'), false);
  d2.resolve('second');
  assert.strictEqual(await p2, 'second');
  assert.strictEqual(cache.get('a'), 'second');
});

test('a load in flight is not an entry, and its lifetime starts when the value arrives', async () => {
  const { cache, clock } = make({ maxSize: 5, ttl: 100 });
  const d = deferred();
  const p = cache.fetch('a', () => d.promise);
  assert.strictEqual(cache.has('a'), false);
  assert.strictEqual(cache.size, 0);
  assert.deepStrictEqual(cache.keys(), []);
  clock.t += 50;
  d.resolve('A');
  await p;
  clock.t += 99;
  assert.strictEqual(cache.get('a'), 'A');
  clock.t += 1;
  assert.strictEqual(cache.get('a'), undefined);
});

test('fetch of an expired entry reports it and loads again; the ttl option is used', async () => {
  const { cache, clock, log } = make({ maxSize: 5, ttl: 100 });
  cache.set('a', 'old', { ttl: 10 });
  clock.t += 10;
  assert.strictEqual(await cache.fetch('a', () => 'new', { ttl: 20 }), 'new');
  assert.deepStrictEqual(log, [['a', 'old', 'expired']]);
  clock.t += 20;
  assert.strictEqual(cache.has('a'), false);
});
