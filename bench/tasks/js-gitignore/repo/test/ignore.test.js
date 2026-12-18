'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createMatcher, walk } = require('../src');

test('names match at any depth', () => {
  const m = createMatcher({ '': '*.log\nnode_modules\n' });
  assert.strictEqual(m.isIgnored('debug.log', false), true);
  assert.strictEqual(m.isIgnored('src/app/debug.log', false), true);
  assert.strictEqual(m.isIgnored('node_modules', true), true);
  assert.strictEqual(m.isIgnored('src/app.js', false), false);
});

test('comments and blank lines', () => {
  const m = createMatcher({ '': '# build output\n\ndist\n' });
  assert.strictEqual(m.isIgnored('dist', true), true);
  assert.strictEqual(m.isIgnored('# build output', false), false);
});

test('negation re-includes', () => {
  const m = createMatcher({ '': '*.log\n!keep.log\n' });
  assert.strictEqual(m.isIgnored('a.log', false), true);
  assert.strictEqual(m.isIgnored('keep.log', false), false);
});

test('directory patterns match only directories', () => {
  const m = createMatcher({ '': 'tmp/\n' });
  assert.strictEqual(m.isIgnored('tmp', true), true);
  assert.strictEqual(m.isIgnored('tmp', false), false);
});

test('a leading slash anchors to the root', () => {
  const m = createMatcher({ '': '/TODO\n' });
  assert.strictEqual(m.isIgnored('TODO', false), true);
  assert.strictEqual(m.isIgnored('docs/TODO', false), false);
});

test('check tells which line decided', () => {
  const m = createMatcher({ '': '# logs\n*.log\n' });
  assert.deepStrictEqual(m.check('x.log', false), { ignored: true, file: '', line: 2, pattern: '*.log' });
  assert.deepStrictEqual(m.check('x.txt', false), { ignored: false, file: null, line: null, pattern: null });
});

test('walk lists kept and ignored files', () => {
  const tree = { '.gitignore': '*.log\n', 'a.js': '', 'b.log': '', lib: { 'c.js': '' } };
  assert.deepStrictEqual(walk(tree), { kept: ['.gitignore', 'a.js', 'lib/c.js'], ignored: ['b.log'] });
});
