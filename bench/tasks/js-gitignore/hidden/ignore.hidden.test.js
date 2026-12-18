'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createMatcher, walk } = require('../src');

// rows: [path, isDir, ignored]
const expect = (files, rows, options) => {
  const m = createMatcher(files, options);
  for (const [p, isDir, want] of rows) assert.strictEqual(m.isIgnored(p, isDir), want, `${p} (${isDir ? 'dir' : 'file'}) with ${JSON.stringify(files)}`);
};
const root = (text, rows, options) => expect({ '': text }, rows, options);

// --- input ---

test('1: files must map valid directory keys to strings', () => {
  assert.throws(() => createMatcher({ '/a': 'x' }), TypeError);
  assert.throws(() => createMatcher({ 'a/': 'x' }), TypeError);
  assert.throws(() => createMatcher({ 'a//b': 'x' }), TypeError);
  assert.throws(() => createMatcher({ 'a/./b': 'x' }), TypeError);
  assert.throws(() => createMatcher({ '': 5 }), TypeError);
  assert.throws(() => createMatcher({ a: null }), TypeError);
  assert.doesNotThrow(() => createMatcher({ '': '', 'a b/#c': '' }));
  assert.doesNotThrow(() => createMatcher({}));
  assert.doesNotThrow(() => createMatcher({ Src: 'a', src: 'b' }));
  assert.doesNotThrow(() => createMatcher({ Src: 'a', src: 'b' }, { ignoreCase: false }));
  assert.throws(() => createMatcher({ Src: 'a', src: 'b' }, { ignoreCase: true }), TypeError);
  assert.throws(() => createMatcher({ 'a/B': '', 'A/b': '' }, { ignoreCase: true }), TypeError);
  assert.doesNotThrow(() => createMatcher({ 'é': '', 'É': '' }, { ignoreCase: true }));
});

test('2: path segments may hold any character other than /', () => {
  root('*\\**\n', [['x*y', false, true], ['xy', false, false]]);
  root('?\n', [['\\', false, true], ['#', false, true]]);
  const m = createMatcher({ '': '' });
  for (const p of ['a b', '#x', '!x', 'a/[b]/c\\d', '...', '.a/..b']) assert.strictEqual(m.isIgnored(p, false), false, p);
});

test('3: invalid paths and isDir values throw TypeError', () => {
  const m = createMatcher({ '': '*' });
  for (const p of ['', '/a', 'a/', 'a//b', '.', 'a/./b', '..', 'a/../b', 5, null, undefined]) {
    assert.throws(() => m.isIgnored(p, false), TypeError, String(p));
    assert.throws(() => m.check(p, false), TypeError, String(p));
  }
  assert.throws(() => m.isIgnored('a', 'yes'), TypeError);
  assert.throws(() => m.check('a'), TypeError);
  assert.throws(() => m.check('a', 1), TypeError);
});

// --- lines ---

test('4: lines split at \\n, a trailing \\r removed, numbered from 1', () => {
  const m = createMatcher({ '': 'a\r\n\r\nb\r\r\nc' });
  assert.deepStrictEqual(m.check('a', false), { ignored: true, file: '', line: 1, pattern: 'a' });
  assert.deepStrictEqual(m.check('b\r', false), { ignored: true, file: '', line: 3, pattern: 'b\r' });
  assert.strictEqual(m.isIgnored('b', false), false);
  assert.deepStrictEqual(m.check('c', false), { ignored: true, file: '', line: 4, pattern: 'c' });
});

test('5: comments only at the start of a line; \\# is a literal #', () => {
  root('#a\n \\#b\n\\#c\nd#e\n', [['#a', false, false], ['a', false, false], ['#c', false, true], ['d#e', false, true], [' #b', false, true], ['\\#c', false, false]]);
  root('  # not a comment\n', [['  # not a comment', false, true]]);
});

test('6: trailing spaces are removed unless escaped', () => {
  root('a  \n', [['a', false, true], ['a  ', false, false]]);
  root('b\\ \n', [['b ', false, true], ['b', false, false]]);
  root('c\\  \n', [['c ', false, true], ['c  ', false, false], ['c', false, false]]);
  root('d\\\\ \n', [['d\\', false, true], ['d\\ ', false, false]]);
  root('e\t\n', [['e\t', false, true], ['e', false, false]]);
  root('f \\ \n', [['f  ', false, true]]);
  root(' g\n', [[' g', false, true], ['g', false, false]]);
  const m = createMatcher({ '': 'x  \r\n' });
  assert.deepStrictEqual(m.check('x', false), { ignored: true, file: '', line: 1, pattern: 'x  ' });
});

test('7: blank lines and lines of spaces match nothing', () => {
  const m = createMatcher({ '': '\n   \n\t\n' });
  assert.strictEqual(m.isIgnored('\t', false), true);
  assert.deepStrictEqual(m.check(' ', false), { ignored: false, file: null, line: null, pattern: null });
  assert.deepStrictEqual(m.check('   ', true), { ignored: false, file: null, line: null, pattern: null });
});

test('8: ! negates; \\! is a literal !', () => {
  root('*.txt\n!a.txt\n', [['a.txt', false, false], ['b.txt', false, true]]);
  root('\\!b\n', [['!b', false, true], ['b', false, false]]);
  root('*\n!!x\n', [['!x', false, false], ['x', false, true]]);
  const m = createMatcher({ '': '*.txt\n!a.txt\n' });
  assert.deepStrictEqual(m.check('a.txt', false), { ignored: false, file: '', line: 2, pattern: '!a.txt' });
});

test('9: one trailing / makes a directory pattern', () => {
  root('out/\n', [['out', true, true], ['out', false, false], ['x/out', true, true], ['out/f', false, true]]);
  root('lib/x/\n', [['lib/x', true, true], ['lib/x', false, false]]);
  root('a\\/\n', [['a', true, false], ['a\\', true, false], ['a\\', false, false]]);
  root('!keep/\n', [['keep', true, false]]);
});

test('10: a / at the start or in the middle anchors the pattern', () => {
  root('/a\n', [['a', false, true], ['x/a', false, false]]);
  root('a/b\n', [['a/b', false, true], ['x/a/b', false, false], ['b', false, false]]);
  root('/a/b/\n', [['a/b', true, true], ['x/a/b', true, false]]);
  root('*/c\n', [['x/c', false, true], ['c', false, false], ['x/y/c', false, false]]);
  expect({ 'sub': '/a\nb/c\n' }, [['sub/a', false, true], ['sub/x/a', false, false], ['sub/b/c', false, true], ['a', false, false], ['sub/x/b/c', false, false]]);
  root('[a/b]\n', [['a', false, true], ['b', true, true], ['x/a', false, false]]);
  root('a[/]b\n', [['a/b', false, false]]);
});

test('11: a pattern without a slash matches the name at any depth', () => {
  root('tmp\n', [['tmp', false, true], ['a/tmp', false, true], ['a/b/tmp', true, true], ['tmpx', false, false]]);
  expect({ 'a': 'n*\n' }, [['a/n1', false, true], ['a/b/n2', false, true], ['n3', false, false], ['b/n4', false, false]]);
});

test('12: patterns that are empty after !, / handling match nothing', () => {
  for (const text of ['/\n', '!\n', '!/\n', '//\n', '!//\n']) {
    const m = createMatcher({ '': text });
    for (const [p, d] of [['a', false], ['a', true], ['!', false], ['x/y', true]]) {
      assert.deepStrictEqual(m.check(p, d), { ignored: false, file: null, line: null, pattern: null }, JSON.stringify(text));
    }
  }
  root('*\n!\n', [['x', false, true]]);
});

// --- glob ---

test('13: matching is case-sensitive and whole-name', () => {
  root('Read.me\n', [['Read.me', false, true], ['read.me', false, false], ['Read.mex', false, false], ['xRead.me', false, false], ['Read-me', false, false]]);
  root('a^b]\n', [['a^b]', false, true]]);
});

test('13: matching works on UTF-8 bytes', () => {
  root('caf?\n', [['café', false, false], ['cafe', false, true]]);
  root('caf??\n', [['café', false, true], ['cafe', false, false]]);
  root('[é]\n', [['é', false, false], ['e', false, false]]);
  root('[é][é]\n', [['é', false, true], ['ée', false, false]]);
  root('[!a]\n', [['é', false, false], ['b', false, true]]);
  root('[!a][!a]\n', [['é', false, true]]);
  root('日?\n', [['日本', false, false], ['日x', false, true]]);
  root('日???\n', [['日本', false, true]]);
  root('*é\n', [['café', false, true], ['cafe', false, false]]);
  root('caf\\é\n', [['café', false, true]]);
  root('????\n', [['😀', false, true], ['abc', false, false]]);
  root('[a-é]?\n', [['é', false, true], ['b', false, false], ['bé', false, false]]);
  root('[à-ÿ][à-ÿ]\n', [['é', false, true], ['ÿ', false, true]]);
  root('é/\n', [['é', true, true], ['x/é/f', false, true]]);
});

test('14: ? matches one character but not /', () => {
  root('a?c\n', [['abc', false, true], ['ac', false, false], ['abbc', false, false], ['a.c', false, true]]);
  root('x/a?c\n', [['x/a?c', false, true], ['x/abc', false, true]]);
  root('x?y/z\n', [['x/y/z', false, false], ['x-y/z', false, true]]);
});

test('15: * matches within one segment, also a leading dot', () => {
  root('*\n', [['.env', false, true], ['a/.git', true, true]]);
  root('docs/*.md\n', [['docs/a.md', false, true], ['docs/.md', false, true], ['docs/x/a.md', false, false]]);
  root('a*b*c\n', [['abc', false, true], ['aXbYbZc', false, true], ['acb', false, false]]);
  root('x/*/y\n', [['x/q/y', false, true], ['x/y', false, false], ['x/q/r/y', false, false]]);
  root('a/*\n', [['a/b', false, true], ['a', true, false]]);
});

test('16: backslash escapes; a trailing lone backslash matches nothing', () => {
  root('\\*\n', [['*', false, true], ['x', false, false]]);
  root('a\\?\n', [['a?', false, true], ['ab', false, false]]);
  root('\\[x]\n', [['[x]', false, true], ['x', false, false]]);
  root('a\\\\b\n', [['a\\b', false, true]]);
  root('\\a\n', [['a', false, true]]);
  for (const text of ['a\\\n', 'a \\\n', '*\\\n']) {
    const m = createMatcher({ '': text });
    for (const p of ['a', 'a\\', 'a \\', 'a ']) assert.strictEqual(m.isIgnored(p, false), false, `${JSON.stringify(text)} ${p}`);
  }
});

test('17: bracket expressions, negation, ] as first member', () => {
  root('[abc]x\n', [['ax', false, true], ['cx', false, true], ['dx', false, false], ['abx', false, false]]);
  root('[!abc]x\n', [['dx', false, true], ['ax', false, false]]);
  root('[^abc]x\n', [['dx', false, true], ['bx', false, false], ['^x', false, true]]);
  root('[]a]\n', [[']', false, true], ['a', false, true], ['b', false, false]]);
  root('[!]a]\n', [[']', false, false], ['a', false, false], ['b', false, true]]);
  root('[\\!a]\n', [['!', false, true], ['a', false, true], ['b', false, false]]);
  root('[a]]\n', [['a]', false, true], ['a', false, false]]);
});

test('18: ranges, escapes and literal - in brackets', () => {
  root('[a-c]\n', [['a', false, true], ['b', false, true], ['c', false, true], ['d', false, false], ['-', false, false]]);
  root('[c-a]\n', [['a', false, false], ['b', false, false], ['c', false, false], ['-', false, false]]);
  root('[-a]\n', [['-', false, true], ['a', false, true], ['b', false, false]]);
  root('[a-]\n', [['-', false, true], ['a', false, true], ['b', false, false]]);
  root('[a-c-e]\n', [['b', false, true], ['-', false, true], ['e', false, true], ['d', false, false]]);
  root('[\\]]\n', [[']', false, true]]);
  root('[a\\-c]\n', [['-', false, true], ['b', false, false], ['c', false, true]]);
  root('[\\!-\\#]\n', [['"', false, true], ['!', false, true], ['#', false, true], ['$', false, false]]);
  root('[0-9][0-9]\n', [['42', false, true], ['4a', false, false]]);
  root('[[:alpha:]]\n', [['a]', false, true], [':]', false, true], ['[]', false, true], ['b', false, false], ['x]', false, false]]);
});

test('19: brackets never match /; an unclosed bracket matches nothing', () => {
  root('a[/]b\n', [['a/b', false, false]]);
  root('a[!x]b\n', [['a/b', false, false], ['ayb', false, true], ['axb', false, false]]);
  for (const text of ['a[b\n', '[]\n', '[!]\n', '*[\n', '[a-\n', 'x/[\n', '[\\]\n']) {
    const m = createMatcher({ '': text });
    for (const p of ['a[b', 'ab', '[]', '[!]', '[', 'x/[', 'a', '[a-', '[\\]', ']']) assert.strictEqual(m.isIgnored(p, false), false, `${JSON.stringify(text)} ${p}`);
  }
});

test('20: which runs of * are **, including after the literal prefix of an anchored pattern', () => {
  root('a**\n', [['abc', false, true], ['a', false, true], ['ba', false, false], ['x/ab', false, true]]);
  root('**b\n', [['xb', false, true], ['b', false, true]]);
  root('x/**y\n', [['x/ay', false, true], ['x/a/y', false, false], ['x/y', false, true]]);
  root('x/a?**\n', [['x/abc', false, true], ['x/a/bc', false, false]]);
  root('***/z\n', [['z', false, true], ['a/b/z', false, true]]);
  root('doc/f**.txt\n', [['doc/f.txt', false, true], ['doc/fx.txt', false, true], ['doc/f/x.txt', false, false]]);
  root('/a**\n', [['a', true, true], ['abc', false, true], ['ab/c/d', true, true], ['ba', false, false], ['x/a', false, false]]);
  root('x/y**/z\n', [['x/y/z', false, true], ['x/yq/z', false, true], ['x/y/q/z', false, true], ['x/yz', false, true], ['x/z', false, false], ['x/y/zw', false, false], ['x/y/z/w', false, true]]);
  root('/b**/c\n', [['b/c', false, true], ['bb/c', false, true], ['bc', false, true], ['b/x/y/c', false, true], ['c', false, false]]);
  root('x/\\a**/c\n', [['x/a/c', false, true], ['x/ab/c', false, true], ['x/a/b/c', false, false]]);
  root('x/[a]**/c\n', [['x/a/c', false, true], ['x/a/b/c', false, false]]);
  expect({ 'd': 'p**\n/q**/r\n' }, [['d/p', false, true], ['d/x/pq', false, true], ['d/q/r', false, true], ['d/qq/s/r', false, true], ['q/r', false, false]]);
  root('/a**\n', [['A/b', false, false]]);
  root('/a**\n', [['A/b/c', false, true]], { ignoreCase: true });
});

test('21: **/ matches zero or more directories', () => {
  root('**/foo\n', [['foo', false, true], ['a/foo', false, true], ['a/b/foo', false, true], ['afoo', false, false]]);
  root('**/foo/bar\n', [['foo/bar', false, true], ['x/foo/bar', false, true], ['x/foo/y/bar', false, false]]);
  root('a/**/b\n', [['a/b', false, true], ['a/x/b', false, true], ['a/x/y/b', false, true], ['ab', false, false], ['x/a/b', false, false], ['a/xb', false, false]]);
  root('/**/c\n', [['c', false, true], ['x/c', false, true]]);
  expect({ 'p': '**/q\n' }, [['p/q', false, true], ['p/x/q', false, true], ['q', false, false]]);
});

test('22: trailing /** matches everything below, not the directory itself', () => {
  root('a/**\n', [['a', true, false], ['a', false, false], ['a/x', false, true], ['a/x/y', false, true], ['b/a/x', false, false]]);
  root('a/**/\n', [['a/x', true, true], ['a/x', false, false], ['a/x/f', false, true]]);
});

test('23: ** alone matches everything', () => {
  root('**\n', [['a', false, true], ['a', true, true]]);
  root('/**\n!x\n', [['x', false, false], ['y/x', false, true]]);
  expect({ 'd': '**\n' }, [['d', true, false], ['d/e', false, true], ['e', false, false]]);
});

// --- which patterns decide ---

test('24: a .gitignore applies strictly inside its directory, relative to it', () => {
  expect({ 'a': 'a\n/b\nc/d\n' }, [
    ['a', true, false], ['a/a', false, true], ['a/x/a', false, true], ['a/b', false, true], ['a/x/b', false, false],
    ['a/c/d', false, true], ['c/d', false, false], ['b', false, false],
  ]);
  expect({ 'a/b': 'c\n' }, [['a/b/c', false, true], ['a/c', false, false], ['c', false, false], ['a/bb/c', false, false]]);
});

test('25: directory patterns only match directories', () => {
  root('cache/\n', [['cache', false, false], ['x/cache', false, false], ['cache', true, true], ['x/cache/f', false, true]]);
  root('*/\n', [['a', false, false], ['a', true, true], ['a/b', false, true]]);
  root('x\n!x/\n', [['x', true, false], ['x', false, true]]);
});

test('26: the last matching pattern wins, deeper files later', () => {
  root('*.log\n!keep.log\n*.log\n', [['keep.log', false, true]]);
  root('!a\na\n', [['a', false, true]]);
  expect({ '': '*.tmp\n', 'src': '!*.tmp\n' }, [['src/a.tmp', false, false], ['a.tmp', false, true], ['lib/a.tmp', false, true]]);
  expect({ 'src': '*.tmp\n', '': '!*.tmp\n' }, [['src/a.tmp', false, true]]);
  expect({ '': 'x\n', 'a': 'y\n', 'a/b': '!x\n' }, [['a/b/x', false, false], ['a/x', false, true], ['a/b/y', false, true]]);
  const m = createMatcher({ '': 'a\n#c\na\n', 's': 'a\n' });
  assert.deepStrictEqual(m.check('a', false), { ignored: true, file: '', line: 3, pattern: 'a' });
  assert.deepStrictEqual(m.check('s/a', false), { ignored: true, file: 's', line: 1, pattern: 'a' });
});

test('27: nothing inside an ignored directory can be re-included', () => {
  root('build/\n!build/keep.txt\n', [['build/keep.txt', false, true]]);
  root('build/*\n!build/keep.txt\n', [['build/keep.txt', false, false], ['build/x.txt', false, true]]);
  expect({ '': 'out\n', 'out': '!*\n' }, [['out/a', false, true]]);
  root('a\n!a/b/c\n', [['a/b/c', false, true]]);
  root('*\n!*/\n!*.c\n', [['d/e/f.c', false, false], ['d/e/f.h', false, true], ['d/e', true, false]]);
  root('/*\n!/a\n/a/*\n!/a/b\n', [['a/b', true, false], ['a/b/c', false, false], ['a/c/d', false, true], ['x/y', false, true]]);
  const m = createMatcher({ '': 'x/\n', 'q': 'y\n!y/z/w\n' });
  assert.deepStrictEqual(m.check('q/y/z/w', false), { ignored: true, file: 'q', line: 1, pattern: 'y' });
  assert.deepStrictEqual(m.check('q/x/y/z', false), { ignored: true, file: '', line: 1, pattern: 'x/' });
});

test('28: check describes the deciding pattern', () => {
  const m = createMatcher({ '': '# top\r\n  \r\n*.o  \r\n!\\!x.o\r\n', 'k/l': 'm/\n' });
  assert.deepStrictEqual(m.check('a.o', false), { ignored: true, file: '', line: 3, pattern: '*.o  ' });
  assert.deepStrictEqual(m.check('!x.o', false), { ignored: false, file: '', line: 4, pattern: '!\\!x.o' });
  assert.deepStrictEqual(m.check('k/l/m/n/p.c', false), { ignored: true, file: 'k/l', line: 1, pattern: 'm/' });
  assert.deepStrictEqual(m.check('k/l/m', false), { ignored: false, file: null, line: null, pattern: null });
  assert.strictEqual(m.isIgnored('k/l/m', true), true);
});

test('29: ignoreCase folds ASCII letters only', () => {
  const ic = { ignoreCase: true };
  root('Makefile\n', [['makefile', false, true], ['MAKEFILE', false, true]], ic);
  root('Makefile\n', [['makefile', false, false]], { ignoreCase: false });
  root('Makefile\n', [['makefile', false, false]]);
  root('[A-C]x\n', [['bX', false, true], ['Bx', false, true], ['dx', false, false]], ic);
  root('[!a]\n', [['A', false, false], ['b', false, true]], ic);
  root('[a]\n', [['A', false, true]], ic);
  root('[Z-a]\n', [['z', false, true], ['A', false, true], ['_', false, true], ['b', false, false]], ic);
  root('é\n', [['É', false, false], ['é', false, true]], ic);
  root('A/**/b\n', [['a/q/B', false, true]], ic);
  root('É\n', [['é', false, false]], ic);
});

test('29: with ignoreCase the keys of files match directories regardless of case', () => {
  const ic = { ignoreCase: true };
  expect({ 'Sub': 'x\n' }, [['sub/x', false, true], ['SUB/X', false, true], ['Sub/x', false, true]], ic);
  expect({ 'Sub': 'x\n' }, [['sub/x', false, false], ['Sub/x', false, true]]);
  expect({ 'a/B': '/c\n' }, [['A/b/C', false, true], ['a/B/x/c', false, false]], ic);
  expect({ 'É': 'x\n' }, [['é/x', false, false]], ic);
  const m = createMatcher({ '': 'x\n', 'Lib': '!x\n' }, ic);
  assert.deepStrictEqual(m.check('lib/x', false), { ignored: false, file: 'Lib', line: 1, pattern: '!x' });
  assert.deepStrictEqual(m.check('lib2/x', false), { ignored: true, file: '', line: 1, pattern: 'x' });
});

// --- walk ---

test('30: walk checks the shape of the tree', () => {
  assert.throws(() => walk({ a: 1 }), TypeError);
  assert.throws(() => walk({ a: null }), TypeError);
  assert.throws(() => walk({ a: ['x'] }), TypeError);
  assert.throws(() => walk({ 'a/b': '' }), TypeError);
  assert.throws(() => walk({ d: { '..': '' } }), TypeError);
  assert.throws(() => walk({ d: { '': '' } }), TypeError);
  assert.throws(() => walk({ '.': {} }), TypeError);
  assert.throws(() => walk('x'), TypeError);
  assert.throws(() => walk({ Src: { '.gitignore': '' }, src: { '.gitignore': '' } }, { ignoreCase: true }), TypeError);
  assert.deepStrictEqual(walk({ Src: { '.gitignore': '' }, src: { '.gitignore': '' } }), { kept: ['Src/.gitignore', 'src/.gitignore'], ignored: [] });
  assert.deepStrictEqual(walk({}), { kept: [], ignored: [] });
});

test('31: walk reads every .gitignore file of the tree', () => {
  const tree = {
    '.gitignore': '*.tmp\n.gitignore\n',
    'a.tmp': '',
    src: { '.gitignore': '!keep.tmp\n/gen/\n', 'keep.tmp': '', 'x.tmp': '', gen: { 'g.js': '' }, sub: { gen: { 'h.js': '' } } },
    docs: { '.gitignore': { 'readme': '' }, 'x.tmp': '' },
  };
  assert.deepStrictEqual(walk(tree), {
    kept: ['src/keep.tmp', 'src/sub/gen/h.js'],
    ignored: ['.gitignore', 'a.tmp', 'docs/.gitignore/', 'docs/x.tmp', 'src/.gitignore', 'src/gen/', 'src/x.tmp'],
  });
  tree['.gitignore'] = '*.tmp\n';
  assert.deepStrictEqual(walk(tree), {
    kept: ['.gitignore', 'docs/.gitignore/readme', 'src/.gitignore', 'src/keep.tmp', 'src/sub/gen/h.js'],
    ignored: ['a.tmp', 'docs/x.tmp', 'src/gen/', 'src/x.tmp'],
  });
  const t2 = { '.gitignore': 'out/\n', out: { '.gitignore': '!*\n', 'a': '' }, b: '' };
  assert.deepStrictEqual(walk(t2), { kept: ['.gitignore', 'b'], ignored: ['out/'] });
  const t3 = { '.gitignore': '[A-Z]*\n', Lib: { '.gitignore': '!*\n', f: '' }, m: '' };
  assert.deepStrictEqual(walk(t3, { ignoreCase: true }), { kept: ['.gitignore'], ignored: ['Lib/', 'm'] });
  assert.deepStrictEqual(walk(t3), { kept: ['.gitignore', 'm'], ignored: ['Lib/'] });
});

test('32: ignored directories are listed once, only when they hold a file', () => {
  const tree = {
    '.gitignore': 'build/\ncache\n',
    build: { a: { b: { c: 'x' } } },
    cache: { empty: {}, more: {} },
    src: { build: {}, cache: { deep: { f: '' } }, ok: { inner: {} } },
    keep: {},
  };
  assert.deepStrictEqual(walk(tree), { kept: ['.gitignore'], ignored: ['build/', 'src/cache/'] });
  assert.deepStrictEqual(walk({ '.gitignore': 'd/*\n!d/k\n', d: { k: { x: '' }, j: { y: '' }, z: '' } }), { kept: ['.gitignore', 'd/k/x'], ignored: ['d/j/', 'd/z'] });
});

test('33: walk sorts both lists by code units', () => {
  const tree = { '.gitignore': '*.o\nd\n', 'b.c': '', 'B.c': '', 'a-b': '', a: { z: '' }, 'é': '', 'z.o': '', 'a.o': '', d: { f: '' }, 'd-x': { 'q.o': '' }, 'c': { 'é.o': '', 'e.o': '' } };
  assert.deepStrictEqual(walk(tree), {
    kept: ['.gitignore', 'B.c', 'a-b', 'a/z', 'b.c', 'é'],
    ignored: ['a.o', 'c/e.o', 'c/é.o', 'd-x/q.o', 'd/', 'z.o'],
  });
});

test('34: walk skips .git directories', () => {
  const tree = {
    '.gitignore': '*.log\n',
    '.git': { config: 'x', '.gitignore': '!*\n', 'HEAD.log': '', objects: { a: '' } },
    sub: { '.git': { y: '' }, 'z.log': '', '.gitignore': '!z.log\n' },
    '.git2': { f: '' },
    pkg: { '.git': 'gitdir: ../x' },
    'a.log': '',
  };
  assert.deepStrictEqual(walk(tree), { kept: ['.git2/f', '.gitignore', 'pkg/.git', 'sub/.gitignore', 'sub/z.log'], ignored: ['a.log'] });
  assert.throws(() => walk({ '.git': { a: 5 } }), TypeError);
  assert.throws(() => walk({ '.git': { 'a/b': '' } }), TypeError);
  assert.deepStrictEqual(walk({ '.gitignore': '.git\n', '.git': { a: '' }, b: { '.git': {} } }), { kept: ['.gitignore'], ignored: [] });
  assert.deepStrictEqual(walk({ x: { '.git': { '.gitignore': '*\n' }, y: '' } }), { kept: ['x/y'], ignored: [] });
});
