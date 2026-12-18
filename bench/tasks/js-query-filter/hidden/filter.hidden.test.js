'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { compile, filter, format, FilterSyntaxError } = require('../src');

const m = (expr, record) => compile(expr)(record);
const table = (expr, rows) => {
  const p = compile(expr);
  for (const [rec, want] of rows) assert.strictEqual(p(rec), want, `${expr} on ${JSON.stringify(rec)}`);
};
const syntax = (expr, pos) => {
  assert.throws(() => compile(expr), (e) => {
    assert.ok(e instanceof FilterSyntaxError, `${expr}: not a FilterSyntaxError: ${e}`);
    assert.strictEqual(e.position, pos, `${expr}: position ${e.position}, wanted ${pos} (${e.message})`);
    assert.match(e.message, new RegExp(`at position ${pos}\\b`));
    return true;
  });
};

// --- precedence ---

test('and binds tighter than or', () => {
  table('a = 1 or b = 1 and c = 1', [[{ a: 1, b: 0, c: 0 }, true], [{ a: 0, b: 1, c: 0 }, false], [{ a: 0, b: 1, c: 1 }, true]]);
  table('a = 1 and b = 1 or c = 1 and d = 1', [
    [{ a: 1, b: 1, c: 0, d: 0 }, true],
    [{ a: 1, b: 0, c: 1, d: 0 }, false],
    [{ a: 0, b: 0, c: 1, d: 1 }, true],
  ]);
});

test('not binds tighter than and', () => {
  table('not a = 1 and b = 1', [[{ a: 2, b: 1 }, true], [{ a: 2, b: 2 }, false], [{ a: 1, b: 1 }, false]]);
  table('b = 1 and not a = 1 or c = 1', [[{ a: 1, b: 1, c: 0 }, false], [{ a: 1, b: 1, c: 1 }, true], [{ a: 0, b: 1, c: 0 }, true]]);
  table('not not a = 1', [[{ a: 1 }, true], [{ a: 2 }, false]]);
});

test('parentheses group', () => {
  table('(a = 1 or b = 1) and c = 1', [[{ a: 1, b: 0, c: 0 }, false], [{ a: 0, b: 1, c: 1 }, true]]);
  table('not (a = 1 or b = 1)', [[{ a: 0, b: 0 }, true], [{ a: 0, b: 1 }, false]]);
  table('((a = 1)) and (not (b = 1 and (c = 1)))', [[{ a: 1, b: 1, c: 1 }, false], [{ a: 1, b: 1, c: 0 }, true]]);
});

test('keywords in any case', () => {
  table('a = 1 AND b = 1 Or NOT c = TRUE', [[{ a: 1, b: 1, c: true }, true], [{ a: 0, b: 1, c: true }, false], [{ a: 0, b: 1, c: false }, true]]);
  table('x IN [NULL, False] or y Contains "z"', [[{}, true], [{ x: false }, true], [{ x: 1, y: 'aza' }, true], [{ x: 1, y: 'a' }, false]]);
});

// --- comparisons ---

test('<= and >= on numbers and strings', () => {
  table('n >= 2 and n <= 4', [[{ n: 2 }, true], [{ n: 4 }, true], [{ n: 5 }, false], [{ n: 1.5 }, false]]);
  table('s >= "b"', [[{ s: 'b' }, true], [{ s: 'ba' }, true], [{ s: 'a' }, false]]);
});

test('strings order by code unit, case-sensitive', () => {
  table('s < "apple"', [[{ s: 'Zed' }, true], [{ s: 'banana' }, false], [{ s: 'app' }, true]]);
  table('s = "Open"', [[{ s: 'open' }, false], [{ s: 'Open' }, true]]);
});

test('different types are never equal and never ordered', () => {
  const r = { age: 34, flag: true, s: '5' };
  assert.strictEqual(m('age = "34"', r), false);
  assert.strictEqual(m('age != "34"', r), true);
  assert.strictEqual(m('age > "30"', r), false);
  assert.strictEqual(m('age <= "40"', r), false);
  assert.strictEqual(m('s < 9', r), false);
  assert.strictEqual(m('flag = 1', r), false);
  assert.strictEqual(m('flag = true', r), true);
  assert.strictEqual(m('flag > false', r), false);
});

test('null', () => {
  const r = { z: null };
  for (const [expr, want] of [
    ['x = null', true], ['x != null', false], ['z = null', true], ['x = z', true],
    ['x < 5', false], ['x >= 0', false], ['x <= null', false], ['null = null', true],
    ['x = 0', false], ['x = ""', false], ['x = false', false], ['x != 0', true],
  ]) assert.strictEqual(m(expr, r), want, expr);
});

test('arrays and objects are never equal', () => {
  const r = { tags: ['a'], o: { k: 1 } };
  assert.strictEqual(m('tags = tags', r), false);
  assert.strictEqual(m('tags != tags', r), true);
  assert.strictEqual(m('o = o', r), false);
  assert.strictEqual(m('o = null', r), false);
  assert.strictEqual(m('tags > 0', r), false);
});

test('a literal may be on the left', () => {
  table('30 < age and "open" = status', [[{ age: 31, status: 'open' }, true], [{ age: 30, status: 'open' }, false]]);
  assert.strictEqual(m('1 = 1', {}), true);
});

test('negative and decimal numbers', () => {
  table('t > -1.5 and t != -0.25', [[{ t: -1 }, true], [{ t: -0.25 }, false], [{ t: -2 }, false]]);
  table('t = 10.50', [[{ t: 10.5 }, true]]);
  table('t<-1', [[{ t: -2 }, true], [{ t: 0 }, false]]);
});

// --- fields ---

test('dotted paths', () => {
  const r = { address: { city: 'Oslo', geo: { lat: 59.9 } }, items: [1, 2], name: 'x', nothing: null };
  for (const [expr, want] of [
    ['address.city = "Oslo"', true],
    ['address.geo.lat > 59', true],
    ['address.zip = null', true],
    ['address.geo.lat.x = null', true],
    ['missing.a.b = null', true],
    ['items.length = null', true],
    ['name.length = null', true],
    ['nothing.a = null', true],
    ['address.city != null', true],
  ]) assert.strictEqual(m(expr, r), want, expr);
});

test('undefined values and case-sensitive field names', () => {
  assert.strictEqual(m('u = null', { u: undefined }), true);
  assert.strictEqual(m('Name = "a"', { name: 'a' }), false);
  assert.strictEqual(m('_x1 = 2', { _x1: 2 }), true);
});

// --- in, contains ---

test('in', () => {
  table('status in ["open", "new"]', [[{ status: 'new' }, true], [{ status: 'old' }, false], [{}, false]]);
  table('n in [1, 2]', [[{ n: 1 }, true], [{ n: '1' }, false]]);
  table('x in [1, "a", true, null]', [[{}, true], [{ x: true }, true], [{ x: 'a' }, true], [{ x: 'A' }, false]]);
  table('x in []', [[{ x: 1 }, false], [{}, false]]);
  table('tags in [1]', [[{ tags: [1] }, false]]);
});

test('not in', () => {
  table('status not in ["open", "new"]', [[{ status: 'new' }, false], [{ status: 'old' }, true], [{}, true]]);
  table('a = 1 and b not in [2] or c = 3', [[{ a: 1, b: 2, c: 0 }, false], [{ a: 1, b: 1, c: 0 }, true], [{ a: 0, b: 2, c: 3 }, true]]);
});

test('contains on strings', () => {
  table('title contains "bug"', [[{ title: 'a bug here' }, true], [{ title: 'a Bug here' }, false], [{ title: 'b' }, false]]);
  table('title contains ""', [[{ title: '' }, true], [{ title: 'x' }, true], [{}, false]]);
  table('title contains 1', [[{ title: 'a1' }, false]]);
});

test('contains on arrays and other values', () => {
  table('tags contains "x"', [[{ tags: ['a', 'x'] }, true], [{ tags: ['X'] }, false], [{ tags: [] }, false], [{}, false], [{ tags: 5 }, false]]);
  table('nums contains 2', [[{ nums: [1, 2] }, true], [{ nums: ['2'] }, false]]);
  table('tags contains null', [[{ tags: [null] }, true], [{ tags: [1] }, false]]);
  table('objs contains 1', [[{ objs: [{ a: 1 }, [1]] }, false]]);
  table('tags contains main', [[{ tags: ['a', 'b'], main: 'b' }, true], [{ tags: ['a'], main: 'b' }, false]]);
});

// --- strings ---

test('single quotes and escapes', () => {
  assert.strictEqual(m("name = 'O\\'Brien'", { name: "O'Brien" }), true);
  assert.strictEqual(m('s = "a\\"b"', { s: 'a"b' }), true);
  assert.strictEqual(m("s = 'say \"hi\"'", { s: 'say "hi"' }), true);
  assert.strictEqual(m('s = "it\'s"', { s: "it's" }), true);
  assert.strictEqual(m('s = "tab\\there\\nline"', { s: 'tab\there\nline' }), true);
  assert.strictEqual(m('s = "back\\\\slash"', { s: 'back\\slash' }), true);
  assert.strictEqual(m('s = "caf\\u00e9 \\u00C9"', { s: 'café É' }), true);
  assert.strictEqual(m('s = "a and b or (c)"', { s: 'a and b or (c)' }), true);
});

test('filter keeps the matching records in order', () => {
  const rs = [{ n: 3 }, { n: 1 }, { n: 2 }, { n: 5 }];
  const out = filter(rs, 'n >= 2 and not n = 5');
  assert.deepStrictEqual(out, [{ n: 3 }, { n: 2 }]);
  assert.strictEqual(out[0], rs[0]);
});

// --- syntax errors ---

test('errors: characters that start no token', () => {
  syntax('a = 1 & b = 2', 6);
  syntax('!a', 0);
  syntax('a = -x', 4);
  syntax('a = 1.', 5);
  syntax('a = .5', 4);
  syntax('a # 1', 2);
});

test('errors: bad paths', () => {
  syntax('a. = 1', 1);
  syntax('a..b = 1', 1);
  syntax('x = 1 and a.1 = 2', 11);
});

test('errors: strings', () => {
  syntax('name = "abc', 7);
  syntax("name = 'abc\"", 7);
  syntax('s = "a\\qb"', 6);
  syntax('s = "\\u12"', 5);
  syntax('s = "abc\\', 4);
  syntax('s = "ab\\u0', 7);
  syntax('s = "ab\\u', 7);
});

test('errors: a token where it does not belong', () => {
  syntax('a = 1)', 5);
  syntax('a and b = 1', 2);
  syntax('a = 1 b = 2', 6);
  syntax('1 < a < 3', 6);
  syntax('a == 1', 3);
  syntax('a = = 1', 4);
  syntax('and a = 1', 0);
  syntax('a = 1 or or b = 1', 9);
  syntax('a not b = 1', 6);
  syntax('a = = 1 #', 4);
  syntax('(a = 1 #', 7);
  syntax('a not #', 6);
  syntax('() ', 1);
});

test('errors: lists', () => {
  syntax('a in [1,]', 8);
  syntax('a in [b]', 6);
  syntax('a in 1', 5);
  syntax('a = [1]', 4);
  syntax('a in [1 2]', 8);
  syntax('a contains [1]', 11);
});

test('errors: the expression ends too early', () => {
  syntax('a = ', 4);
  syntax('a =', 3);
  syntax('(a = 1 or b = 2', 15);
  syntax('', 0);
  syntax('   ', 3);
  syntax('a = 1 and', 9);
  syntax('not', 3);
  syntax('a in [1,', 8);
});

test('errors are thrown before any record is read', () => {
  assert.throws(() => filter([], 'a = '), FilterSyntaxError);
  assert.throws(() => compile('x in ['), FilterSyntaxError);
});

// --- format ---

test('format: minimal parentheses', () => {
  for (const [input, want] of [
    ['((a = 1))', 'a = 1'],
    ['(a = 1 and b = 1) and c = 1', 'a = 1 and b = 1 and c = 1'],
    ['a = 1 and (b = 1 and c = 1)', 'a = 1 and (b = 1 and c = 1)'],
    ['a=1 or b=1 and c=1', 'a = 1 or b = 1 and c = 1'],
    ['(a=1 or b=1) and c=1', '(a = 1 or b = 1) and c = 1'],
    ['a = 1 and (b = 1 or c = 1)', 'a = 1 and (b = 1 or c = 1)'],
    ['a = 1 or (b = 1 or c = 1)', 'a = 1 or (b = 1 or c = 1)'],
    ['(a = 1 or b = 1) or c = 1', 'a = 1 or b = 1 or c = 1'],
    ['a = 1 or (b = 1 and c = 1)', 'a = 1 or b = 1 and c = 1'],
    ['not (a = 1 or b = 1)', 'not (a = 1 or b = 1)'],
    ['not (not (a = 1))', 'not not a = 1'],
    ['(not a = 1) and b = 1', 'not a = 1 and b = 1'],
  ]) assert.strictEqual(format(input), want, input);
});

test('format: tokens in standard form', () => {
  for (const [input, want] of [
    ['A.b>=-1.50 AND s CONTAINS \'it\\\'s\'', 'A.b >= -1.5 and s contains "it\'s"'],
    ['n = 007 or n = 10.50', 'n = 7 or n = 10.5'],
    ['s = "a\\"b\\\\c\\nd\\te\\u00e9"', 's = "a\\"b\\\\c\\nd\\te\u00e9"'],
    ['x IN[1,"a" ,NULL,TRUE]', 'x in [1, "a", null, true]'],
    ['x in [ ]', 'x in []'],
    ['not x in [1]', 'x not in [1]'],
    ['not (x in [1])', 'x not in [1]'],
    ['x NOT IN [2]', 'x not in [2]'],
    ['not not x in [1]', 'not x not in [1]'],
    ['5 < age', '5 < age'],
  ]) assert.strictEqual(format(input), want, input);
});

test('format: syntax errors as for compile', () => {
  assert.throws(() => format('a = '), (e) => e instanceof FilterSyntaxError && e.position === 4);
});
