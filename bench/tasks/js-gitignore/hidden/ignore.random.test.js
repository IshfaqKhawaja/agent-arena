'use strict';
// Randomised checks against a reference implementation of the specification (seeded, so every run
// checks the same .gitignore trees and paths).
const test = require('node:test');
const assert = require('node:assert');
const { createMatcher, walk } = require('../src');
const { createMatcher: refCreateMatcher, walk: refWalk } = require('./ref/reference');
const { generator } = require('./ref/generate');

function outcome(m, p, isDir) {
  try {
    const r = m.check(p, isDir);
    return { ignored: r.ignored, file: r.file, line: r.line, pattern: r.pattern };
  } catch (e) {
    return { threw: String(e && e.name) };
  }
}

function check(seed, trees, { ignoreCase }) {
  const g = generator(seed);
  for (let k = 0; k < trees; k++) {
    const files = g.tree();
    const options = ignoreCase ? { ignoreCase: true } : undefined;
    let ref;
    try {
      ref = refCreateMatcher(files, options);
    } catch (e) {
      assert.throws(() => createMatcher(files, options), TypeError, `createMatcher(${JSON.stringify(files)}, ${JSON.stringify(options)})`);
      continue;
    }
    const m = createMatcher(files, options);
    for (let q = 0; q < 30; q++) {
      const p = g.path();
      const isDir = g.chance(0.35);
      assert.deepStrictEqual(outcome(m, p, isDir), outcome(ref, p, isDir), `check(${JSON.stringify(p)}, ${isDir})${ignoreCase ? ' with ignoreCase' : ''} with files ${JSON.stringify(files)}`);
    }
  }
}

test('random .gitignore trees decide as specified (1)', () => check(101, 150, { ignoreCase: false }));
test('random .gitignore trees decide as specified (2)', () => check(202, 150, { ignoreCase: false }));
test('random .gitignore trees decide as specified (3)', () => check(303, 150, { ignoreCase: false }));
test('random .gitignore trees decide as specified with ignoreCase', () => check(404, 150, { ignoreCase: true }));

function result(fn) {
  try {
    return fn();
  } catch (e) {
    return { threw: String(e && e.name) };
  }
}

function checkWalk(seed, count) {
  const g = generator(seed);
  for (let k = 0; k < count; k++) {
    const tree = g.walkTree();
    const options = g.chance(0.25) ? { ignoreCase: true } : undefined;
    assert.deepStrictEqual(result(() => walk(tree, options)), result(() => refWalk(tree, options)), `walk(${JSON.stringify(tree)}, ${JSON.stringify(options)})`);
  }
}

test('random trees walk as specified (1)', () => checkWalk(505, 300));
test('random trees walk as specified (2)', () => checkWalk(606, 300));
