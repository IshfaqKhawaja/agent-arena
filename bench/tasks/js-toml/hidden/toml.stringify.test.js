'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse, stringify } = require('../src');

const out = (v, want) => assert.strictEqual(stringify(v), want, JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? `${x}n` : x)));
const pair = (v, want) => out({ v }, `v = ${want}\n`);
const dt = (type, value) => ({ type, value });

test('41: accepted values; everything else is a TypeError', () => {
  for (const bad of [undefined, null, () => 1, Symbol('s'), new Date(0), new Map(), 2n ** 63n, -(2n ** 63n) - 1n, '\ud800', 'a\udc00b', [1, undefined], { x: null }]) {
    assert.throws(() => stringify({ v: bad }), TypeError, String(typeof bad));
  }
  assert.throws(() => stringify({ v: [{ a: [null] }] }), TypeError);
  assert.throws(() => stringify({ '\ud800': 1 }), TypeError);
  for (const bad of [null, [], 'x', 5, new Date(0), dt('local-date', '2020-01-01')]) assert.throws(() => stringify(bad), TypeError);
  class Box {}
  assert.throws(() => stringify({ v: new Box() }), TypeError);
  out(Object.assign(Object.create(null), { a: Object.assign(Object.create(null), { b: 1 }) }), '[a]\nb = 1\n');
  pair(2n ** 63n - 1n, '9223372036854775807');
  pair(-(2n ** 63n), '-9223372036854775808');
  pair('😀', '"😀"');
});

test('42: keys in Object.keys order, __proto__ included', () => {
  out({ b: 1, a: 2, 10: 3, 2: 4 }, '2 = 4\n10 = 3\nb = 1\na = 2\n');
  out(JSON.parse('{"__proto__": 1, "x": {"__proto__": {"y": 2}}}'), '__proto__ = 1\n\n[x.__proto__]\ny = 2\n');
  out(parse('z = 1\n[t]\nb = 2\na = 3'), 'z = 1\n\n[t]\nb = 2\na = 3\n');
});

test('43: bare and quoted keys', () => {
  out({ 'A-z_09': 1, '': 2, 'a b': 3, 'a.b': 4, 'é': 5, 'say "hi"': 6, "it's": 7, 'tab\tkey': 8, 'C:\\x': 9 },
    'A-z_09 = 1\n"" = 2\n"a b" = 3\n"a.b" = 4\n"é" = 5\n\'say "hi"\' = 6\n"it\'s" = 7\n"tab\\tkey" = 8\n\'C:\\x\' = 9\n');
  out({ 'a.b': { 'c d': {}, e: [{}] } }, '["a.b"."c d"]\n\n[["a.b".e]]\n');
});

test('44: literal or basic strings, and escapes', () => {
  pair('plain', '"plain"');
  pair('', '""');
  pair('C:\\Users', "'C:\\Users'");
  pair('say "hi"', '\'say "hi"\'');
  pair('tab\t"x"', "'tab\t\"x\"'");
  pair('it\'s "q"', '"it\'s \\"q\\""');
  pair('a\\b\nc', '"a\\\\b\\nc"');
  pair('\b\t\n\f\r', '"\\b\\t\\n\\f\\r"');
  pair('\u0000\u001b\u001f\u007f', '"\\u0000\\u001B\\u001F\\u007F"');
  pair('\u0080é日\u2028', '"\u0080é日\u2028"');
  pair("it's", '"it\'s"');
  pair('"\u0001', '"\\"\\u0001"');
});

test('45: numbers, BigInts, booleans and date values', () => {
  pair(42, '42');
  pair(-7, '-7');
  pair(0, '0');
  pair(-0, '-0.0');
  pair(1.5, '1.5');
  pair(-0.001, '-0.001');
  pair(1e21, '1e+21');
  pair(1e-7, '1e-7');
  pair(2 ** 60, '1152921504606847000.0');
  pair(2 ** 53, '9007199254740992.0');
  pair(2 ** 53 - 1, '9007199254740991');
  pair(-(2 ** 53), '-9007199254740992.0');
  pair(NaN, 'nan');
  pair(Infinity, 'inf');
  pair(-Infinity, '-inf');
  pair(5n, '5');
  pair(-12345678901234567890n / 10n, '-1234567890123456789');
  pair(true, 'true');
  pair(false, 'false');
  pair(dt('local-date', '1979-05-27'), '1979-05-27');
  pair(dt('offset-datetime', '1979-05-27T07:32:00Z'), '1979-05-27T07:32:00Z');
  pair(dt('local-time', 'anything'), 'anything');
});

test('46: inline forms of arrays and tables', () => {
  pair([1, 'a', [true, []], { x: 1, 'y z': [2] }, {}], '[1, "a", [true, []], { x = 1, "y z" = [2] }, {}]');
  pair([], '[]');
  pair([[{ a: 1 }], [{}]], '[[{ a = 1 }], [{}]]');
  out({ t: { a: [{ b: { c: 1 } }, 1] } }, '[t]\na = [{ b = { c = 1 } }, 1]\n');
  pair([dt('local-date', '2020-01-01'), { type: 'local-date', value: '2020-01-01', x: 1 }], '[2020-01-01, { type = "local-date", value = "2020-01-01", x = 1 }]');
});

test('47: sections, arrays of tables and ordinary arrays', () => {
  out({ d: [dt('local-date', '2020-01-01')] }, 'd = [2020-01-01]\n');
  out({ d: [{ type: 'other', value: 'v' }] }, '[[d]]\ntype = "other"\nvalue = "v"\n');
  out({ d: { type: 'local-time', value: 7 } }, '[d]\ntype = "local-time"\nvalue = 7\n');
  out({ d: [{ a: 1 }, 2] }, 'd = [{ a = 1 }, 2]\n');
  out({ d: [{ a: 1 }, dt('local-date', '2020-01-01')] }, 'd = [{ a = 1 }, 2020-01-01]\n');
  out({ e: [], f: [{}] }, 'e = []\n\n[[f]]\n');
  out({ x: { y: [{ z: [{ w: 1 }] }] } }, '[[x.y]]\n\n[[x.y.z]]\nw = 1\n');
});

test('48: pairs before sections, sections in key order', () => {
  out({ s: { a: 1 }, b: 2, l: [{ c: 3 }], d: 4, t: { e: 5 } }, 'b = 2\nd = 4\n\n[s]\na = 1\n\n[[l]]\nc = 3\n\n[t]\ne = 5\n');
  out({ a: [{ x: 1, sub: { y: 2 }, more: [{ z: 3 }] }, { x: 4 }] }, '[[a]]\nx = 1\n\n[a.sub]\ny = 2\n\n[[a.more]]\nz = 3\n\n[[a]]\nx = 4\n');
});

test('49: which tables get a header', () => {
  out({ a: { b: { c: { d: 1 } } } }, '[a.b.c]\nd = 1\n');
  out({ a: { b: {} } }, '[a.b]\n');
  out({ a: {} }, '[a]\n');
  out({ a: { x: 1, b: {} } }, '[a]\nx = 1\n\n[a.b]\n');
  out({ a: { b: [{}] } }, '[[a.b]]\n');
  out({ a: { b: {}, c: { d: {} } } }, '[a.b]\n\n[a.c.d]\n');
  out({ a: [{ b: {} }] }, '[[a]]\n\n[a.b]\n');
  out({ 'k-1': { '2': { 'x y': { v: 1 } } } }, '[k-1.2."x y"]\nv = 1\n');
});

test('50: lines, empty lines and the final newline', () => {
  out({}, '');
  out({ a: 1 }, 'a = 1\n');
  out({ t: {} }, '[t]\n');
  out({ title: 'x', owner: { name: 'T' }, db: { ports: [8000, 8001], temp: { max: 79.5 } }, items: [{ name: 'Hammer' }, {}] },
    'title = "x"\n\n[owner]\nname = "T"\n\n[db]\nports = [8000, 8001]\n\n[db.temp]\nmax = 79.5\n\n[[items]]\nname = "Hammer"\n\n[[items]]\n');
  const doc = 'a = 1\n\n[b.c]\nd = [1, { e = "f" }]\n\n[[g]]\n\n[[g]]\nh = 1979-05-27T07:32:00Z\n';
  assert.strictEqual(stringify(parse(doc)), doc);
});
