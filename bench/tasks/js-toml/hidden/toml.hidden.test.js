'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse, TomlError } = require('../src');

const ok = (text, want) => assert.deepStrictEqual(parse(text), want, JSON.stringify(text));
const val = (text) => parse(`v = ${text}`).v;
const err = (text, line) => {
  assert.throws(() => parse(text), (e) => {
    assert.ok(e instanceof TomlError, `${JSON.stringify(text)}: not a TomlError: ${e && e.stack}`);
    assert.strictEqual(e.line, line, `${JSON.stringify(text)}: line ${e.line}, wanted ${line} (${e.message})`);
    assert.match(e.message, new RegExp(`line ${line}\\b`));
    return true;
  });
};
const dt = (type, value) => ({ type, value });

// --- result and errors ---

test('1: text must be a string', () => {
  for (const x of [undefined, null, 5, Buffer.from('a = 1'), ['a = 1']]) {
    assert.throws(() => parse(x), (e) => e instanceof TypeError && !(e instanceof TomlError));
  }
  ok('', {});
  ok('\n\n  \n', {});
});

test('2: tables are plain objects with own keys, also __proto__', () => {
  const r = parse('__proto__ = 1\nconstructor = 2\nhasOwnProperty = 3\n[toString]\nx = 1\n[__proto__x]\n');
  assert.strictEqual(Object.getPrototypeOf(r), Object.prototype);
  assert.deepStrictEqual(Object.keys(r).sort(), ['__proto__', '__proto__x', 'constructor', 'hasOwnProperty', 'toString']);
  assert.strictEqual(Object.getOwnPropertyDescriptor(r, '__proto__').value, 1);
  assert.deepStrictEqual(r, JSON.parse('{"__proto__":1,"constructor":2,"hasOwnProperty":3,"toString":{"x":1},"__proto__x":{}}'));
  const d = Object.getOwnPropertyDescriptor(r, 'constructor');
  assert.ok(d.enumerable && d.writable);
  const t = parse('a.__proto__.b = 1\n[c.__proto__]\nd = 2\n');
  assert.deepStrictEqual(t, JSON.parse('{"a":{"__proto__":{"b":1}},"c":{"__proto__":{"d":2}}}'));
  assert.strictEqual(Object.getPrototypeOf(t.a), Object.prototype);
  ok('x = { __proto__ = 1 }', JSON.parse('{"x":{"__proto__":1}}'));
  err('__proto__ = 1\n__proto__ = 2', 2);
  ok('constructor.x = 1', JSON.parse('{"constructor":{"x":1}}'));
  ok('[valueOf]\n[toString.x]', { valueOf: {}, toString: { x: {} } });
});

test('3: errors are TomlErrors with a line', () => {
  err('a = 1\nb = \n', 2);
  err('a = 1\n\n\nb = c\n', 4);
  const e = (() => {
    try {
      parse('x = 1\ny = ?');
    } catch (ex) {
      return ex;
    }
  })();
  assert.ok(e instanceof Error && e instanceof TomlError && typeof e.line === 'number');
});

// --- lines, whitespace, comments ---

test('4: CRLF line ends; a lone CR is an error everywhere', () => {
  ok('a = 1\r\nb = "x"\r\n\r\n[t]\r\nc = 2', { a: 1, b: 'x', t: { c: 2 } });
  err('a = 1\rb = 2', 1);
  err('a = 1\n\rb = 2', 2);
  err('a = "x\ry"', 1);
  err("a = 'x\ry'", 1);
  err('a = 1 # c\r', 1);
  err('a = """x\ry"""', 1);
  err('a = [\n1,\r\n2\r]', 3);
});

test('5: comments, and control characters in them', () => {
  ok('# only a comment\n   # indented\na = 1 # tail # more\n#\n', { a: 1 });
  ok('a = "# not a comment" # but this is\nb = \'#\'', { a: '# not a comment', b: '#' });
  ok('# tab\there and unicode é 😀\na = 1', { a: 1 });
  err('# bad \u0001 char\na = 1', 1);
  err('a = 1\n# bad \u007f', 2);
  err('a = 1 # \u001f', 1);
  err('a = [\n1, # \u0000\n]', 2);
});

test('6: one pair or header per line', () => {
  err('a = 1 b = 2', 1);
  err('a = 1, b = 2', 1);
  err('[a] b = 1', 1);
  err('[a]]', 1);
  err('a = "x" "y"', 1);
  err('a = 1\nb = 2 3', 2);
  err('= 1', 1);
  ok('  a = 1\n\t[t]  # c\n  b = 2\t', { a: 1, t: { b: 2 } });
});

// --- keys ---

test('7: bare keys, also number-like and boolean-like', () => {
  ok('A-b_9 = 1\n1234 = 2\ntrue = 3\n-- = 4', { 'A-b_9': 1, 1234: 2, true: 3, '--': 4 });
  ok('3.14 = 1', { 3: { 14: 1 } });
  err('a$ = 1', 1);
  err('é = 1', 1);
  err('a b = 1', 1);
});

test('8: quoted keys', () => {
  ok('"" = 1\n\'x y\' = 2\n"a\\u0062" = 3\n"#" = 4', { '': 1, 'x y': 2, ab: 3, '#': 4 });
  err('"a" = 1\na = 2', 2);
  err('ab = 1\n"a\\u0062" = 2', 2);
  err("'a b' = 1\n\"a b\" = 2", 2);
  err('"""a""" = 1', 1);
  err("'''a''' = 1", 1);
  err('"a\\x" = 1', 1);
  err('"a\nb" = 1', 1);
});

test('9: dotted keys with whitespace around the dots', () => {
  ok('a . b\t.c = 1\n"x.y".z = 2\na.\'b\'.d = 3', { a: { b: { c: 1, d: 3 } }, 'x.y': { z: 2 } });
  err('a. = 1', 1);
  err('.a = 1', 1);
  err('a..b = 1', 1);
});

test('10: key, = and the start of the value on one line', () => {
  err('a\n= 1', 1);
  err('a =\n1', 1);
  err('a = # nothing\n', 1);
  err('a = ', 1);
  err('a', 1);
  err('a = 1\nb', 2);
  err('a = 1\nb =', 2);
  err('a = 1\nb\n', 2);
  ok('a=1\nb\t=\t2', { a: 1, b: 2 });
});

// --- strings ---

test('11: basic strings and escapes', () => {
  assert.strictEqual(val('"a\\b\\t\\n\\f\\r\\"\\\\z"'), 'a\b\t\n\f\r"\\z');
  assert.strictEqual(val('"\\u00e9\\u00E9\\U0001F600\\u0000"'), 'éé😀\u0000');
  assert.strictEqual(val('"tab\there"'), 'tab\there');
  assert.strictEqual(val('""'), '');
  assert.strictEqual(val('"\'"'), "'");
  for (const bad of ['"\\x41"', '"\\\'"', '"\\a"', '"\\e"', '"\\0"', '"\\ "', '"\\u12"', '"\\u12G4"', '"\\U0000004"', '"\\uD800"', '"\\uDFFF"', '"\\U00110000"', '"\\UFFFFFFFF"']) err(`v = ${bad}`, 1);
  err('v = "abc', 1);
  err('v = "abc\n"', 1);
  err('v = "a\u0001b"', 1);
  err('v = "a\u007fb"', 1);
  err('a = 1\nv = "x\\q"', 2);
});

test('12: multi-line basic strings', () => {
  assert.strictEqual(val('"""\nline1\nline2"""'), 'line1\nline2');
  assert.strictEqual(val('"""\r\nline1\r\nline2\r\n"""'), 'line1\nline2\n');
  assert.strictEqual(val('"""\n\nx"""'), '\nx');
  assert.strictEqual(val('"""a\\tb\\u00e9 "quoted" """'), 'a\tbé "quoted" ');
  assert.strictEqual(val('""""""'), '');
  assert.strictEqual(val('"""tab\there"""'), 'tab\there');
  err('v = """a\\xb"""', 1);
  err('v = """\nok\nbad \\x\n"""', 3);
  err('v = """\na\u0002b"""', 2);
  err('v = """\nabc\n', 3);
  err('v = """abc', 1);
  err('v = """\nabc\n\n\n', 5);
});

test('13: line-ending backslash', () => {
  assert.strictEqual(val('"""\nThe quick \\\n\n\n    brown \\\n    fox."""'), 'The quick brown fox.');
  assert.strictEqual(val('"""a \\   \t\n  \t\n  b"""'), 'a b');
  assert.strictEqual(val('"""a\\\r\n   b"""'), 'ab');
  assert.strictEqual(val('"""a\\\n   """'), 'a');
  assert.strictEqual(val('"""a\\\\\nb"""'), 'a\\\nb');
  err('v = """a\\   b"""', 1);
  err('v = """\nx\n  a \\ \tb\n"""', 3);
  err('v = """a\\   ', 1);
});

test('14: literal strings', () => {
  assert.strictEqual(val("'C:\\Users\\nodejs\\templates'"), 'C:\\Users\\nodejs\\templates');
  assert.strictEqual(val("'<\\i\\c*\\s*>'"), '<\\i\\c*\\s*>');
  assert.strictEqual(val("'tab\there \"x\"'"), 'tab\there "x"');
  assert.strictEqual(val("''"), '');
  err("v = 'abc", 1);
  err("v = 'a\nb'", 1);
  err("v = 'a\u0001'", 1);
  err("v = 'it's'", 1);
});

test('15: multi-line literal strings', () => {
  assert.strictEqual(val("'''\nI [dw]on't need \\d{2} apples\n'''"), "I [dw]on't need \\d{2} apples\n");
  assert.strictEqual(val("'''\r\na\r\nb'''"), 'a\nb');
  assert.strictEqual(val("'''a\\\n  b'''"), 'a\\\n  b');
  assert.strictEqual(val("'''tab\t'''"), 'tab\t');
  err("v = '''a\u0000b'''", 1);
  err("v = '''\nabc", 2);
});

test('16: quotes inside multi-line strings', () => {
  assert.strictEqual(val('""""This," she said, "is just a pointless statement.""""'), '"This," she said, "is just a pointless statement."');
  assert.strictEqual(val('"""a"""'), 'a');
  assert.strictEqual(val('"""a""""'), 'a"');
  assert.strictEqual(val('"""a"""""'), 'a""');
  assert.strictEqual(val('"""a""b"""'), 'a""b');
  assert.strictEqual(val('"""""a"""'), '""a');
  assert.strictEqual(val("'''Here are fifteen quotation marks: \"\"\"\"\"\"\"\"\"\"\"\"\"\"\"'''"), 'Here are fifteen quotation marks: """""""""""""""');
  assert.strictEqual(val("''''That,' she said, 'is still pointless.''''"), "'That,' she said, 'is still pointless.'");
  assert.strictEqual(val("'''a'''''"), "a''");
  err('v = """a""""""', 1);
  err("v = '''a''''''", 1);
  err('v = """a"""b"""', 1);
  err('v = """\n\na""""""""', 3);
});

// --- integers ---

test('17: decimal integers without leading zeros', () => {
  assert.strictEqual(val('0'), 0);
  assert.strictEqual(val('+0'), 0);
  assert.strictEqual(val('+99'), 99);
  assert.strictEqual(val('-17'), -17);
  for (const bad of ['01', '-01', '00', '+00', '007', '++1', '--1', '1-', '+', '-']) err(`v = ${bad}`, 1);
});

test('18: underscores only between digits', () => {
  assert.strictEqual(val('1_000'), 1000);
  assert.strictEqual(val('5_349_221'), 5349221);
  assert.strictEqual(val('1_2_3_4_5'), 12345);
  assert.strictEqual(val('0xdead_BEEF'), 0xdeadbeef);
  assert.strictEqual(val('0b1_0'), 2);
  assert.strictEqual(val('0o7_7'), 63);
  assert.strictEqual(val('1_0.0_1e1_0'), 10.01e10);
  for (const bad of ['_1', '1_', '1__0', '0x_1', '0x1_', '0b_1', '0o1__0', '1_.5', '1._5', '1.5_', '1e_5', '1_e5', '1e5_', '-_1', '+_1', '0_1']) err(`v = ${bad}`, 1);
});

test('19: hex, octal and binary', () => {
  assert.strictEqual(val('0xDEADBEEF'), 3735928559);
  assert.strictEqual(val('0xdeadbeef'), 3735928559);
  assert.strictEqual(val('0x00ff'), 255);
  assert.strictEqual(val('0o01234567'), 342391);
  assert.strictEqual(val('0o755'), 493);
  assert.strictEqual(val('0b11010110'), 214);
  assert.strictEqual(val('0x0'), 0);
  for (const bad of ['0X1F', '0O7', '0B1', '+0x1', '-0x1', '-0b1', '+0o7', '0x', '0o', '0b', '0xG', '0o8', '0b2', '0x1.5', '0b1e1']) err(`v = ${bad}`, 1);
});

test('20: integers are 64-bit', () => {
  assert.strictEqual(val('9223372036854775807'), 9223372036854775807n);
  assert.strictEqual(val('-9223372036854775808'), -9223372036854775808n);
  assert.strictEqual(val('0x7FFFFFFFFFFFFFFF'), 9223372036854775807n);
  assert.strictEqual(val('0o777777777777777777777'), 9223372036854775807n);
  for (const bad of ['9223372036854775808', '-9223372036854775809', '0x8000000000000000', '0xFFFFFFFFFFFFFFFF', '0o1000000000000000000000', '99999999999999999999999']) err(`v = ${bad}`, 1);
});

test('21: booleans; other bare words are errors', () => {
  ok('a = true\nb = false', { a: true, b: false });
  for (const bad of ['True', 'FALSE', 'yes', 'abc', 'true1', 'truefalse', 'Inf', 'NaN', 'infinity', 'null', 't']) err(`v = ${bad}`, 1);
  err('a = 1\nb = tru', 2);
});

test('22: inf and nan', () => {
  assert.strictEqual(val('inf'), Infinity);
  assert.strictEqual(val('+inf'), Infinity);
  assert.strictEqual(val('-inf'), -Infinity);
  assert.ok(Number.isNaN(val('nan')));
  assert.ok(Number.isNaN(val('+nan')));
  assert.ok(Number.isNaN(val('-nan')));
  for (const bad of ['inf_', 'nan0', '++inf', '-Inf', 'iNf', 'in']) err(`v = ${bad}`, 1);
});

test('23: safe integers are numbers, others BigInts; -0 is 0', () => {
  assert.strictEqual(val('9007199254740991'), 9007199254740991);
  assert.strictEqual(val('-9007199254740991'), -9007199254740991);
  assert.strictEqual(val('9007199254740992'), 9007199254740992n);
  assert.strictEqual(val('-9007199254740992'), -9007199254740992n);
  assert.strictEqual(val('0x20000000000000'), 9007199254740992n);
  assert.strictEqual(val('0x1FFFFFFFFFFFFF'), 9007199254740991);
  assert.ok(Object.is(val('-0'), 0));
  assert.ok(Object.is(val('+0'), 0));
  assert.deepStrictEqual(val('[1, 1234567890123456789, -0, -0.0]'), [1, 1234567890123456789n, 0, -0]);
});

// --- floats ---

test('24: float forms', () => {
  assert.strictEqual(val('+1.0'), 1);
  assert.strictEqual(val('3.1415'), 3.1415);
  assert.strictEqual(val('-0.01'), -0.01);
  assert.strictEqual(val('5e+22'), 5e22);
  assert.strictEqual(val('1e06'), 1e6);
  assert.strictEqual(val('-2E-2'), -0.02);
  assert.strictEqual(val('6.626e-34'), 6.626e-34);
  assert.strictEqual(val('1e007'), 1e7);
  assert.strictEqual(val('0.0'), 0);
  assert.strictEqual(val('0e0'), 0);
  assert.strictEqual(val('224_617.445_991_228'), 224617.445991228);
  for (const bad of ['1.', '.5', '1.e5', '1e', '1.5e+', '03.14', '+.5', '1.5.2', '1e5.5', '-01.0', '00.1', '1e+-1', '1.5E', '1,5', '.e5']) err(`v = ${bad}`, 1);
});

test('25: float values come from Number()', () => {
  assert.ok(Object.is(val('-0.0'), -0));
  assert.ok(Object.is(val('+0.0'), 0));
  assert.ok(Object.is(val('-0e0'), -0));
  assert.ok(Object.is(val('-0'), 0));
  assert.strictEqual(val('1e400'), Infinity);
  assert.strictEqual(val('-1e400'), -Infinity);
  assert.strictEqual(val('1e-400'), 0);
  assert.strictEqual(val('0.1_2'), 0.12);
  assert.strictEqual(typeof val('1.0'), 'number');
});

// --- dates and times ---

test('26: date and time forms', () => {
  assert.deepStrictEqual(val('1979-05-27T07:32:00Z'), dt('offset-datetime', '1979-05-27T07:32:00Z'));
  assert.deepStrictEqual(val('1979-05-27T00:32:00-07:00'), dt('offset-datetime', '1979-05-27T00:32:00-07:00'));
  assert.deepStrictEqual(val('1979-05-27T00:32:00.999999+05:30'), dt('offset-datetime', '1979-05-27T00:32:00.999999+05:30'));
  assert.deepStrictEqual(val('1979-05-27T07:32:00'), dt('local-datetime', '1979-05-27T07:32:00'));
  assert.deepStrictEqual(val('1979-05-27T00:32:00.5'), dt('local-datetime', '1979-05-27T00:32:00.5'));
  assert.deepStrictEqual(val('1979-05-27'), dt('local-date', '1979-05-27'));
  assert.deepStrictEqual(val('07:32:00'), dt('local-time', '07:32:00'));
  assert.deepStrictEqual(val('00:32:00.999999'), dt('local-time', '00:32:00.999999'));
  for (const bad of ['07:32', '1979-05-27 07:32', '1979-05-27T07:32', '1979-5-27', '1979-05-7', '79-05-27', '7:32:00', '07:32:0', '1979-05-27T07:32:00.', '1979-05-27T07:32:00+0530', '1979-05-27T07:32:00+05', '1979-05-27T07:32:00 Z', '1979-05-27T07:32:00ZZ', '1979-05-27T', '12345-01-01', '1979-05-27T07:32:00.5.5', '1979-05-27X07:32:00', '1979-05-27T07:32:00+5:30']) err(`v = ${bad}`, 1);
});

test('27: date and time ranges', () => {
  assert.deepStrictEqual(val('2000-02-29'), dt('local-date', '2000-02-29'));
  assert.deepStrictEqual(val('2024-02-29'), dt('local-date', '2024-02-29'));
  assert.deepStrictEqual(val('1999-12-31T23:59:59-23:59'), dt('offset-datetime', '1999-12-31T23:59:59-23:59'));
  assert.deepStrictEqual(val('2021-04-30 00:00:00'), dt('local-datetime', '2021-04-30T00:00:00'));
  for (const bad of ['1900-02-29', '2023-02-29', '2021-02-30', '2021-04-31', '2021-06-31', '2021-09-31', '2021-11-31', '2021-13-01', '2021-00-10', '2021-01-00', '2021-01-32', '24:00:00', '23:60:00', '23:59:60', '2021-01-01T00:00:00+24:00', '2021-01-01T00:00:00-00:60', '2021-02-29T00:00:00Z']) err(`v = ${bad}`, 1);
});

test('28: a date followed by a space', () => {
  ok('d = 1979-05-27 # birthday', { d: dt('local-date', '1979-05-27') });
  ok('d = [1979-05-27 , 1979-05-28 07:00:00 ]', { d: [dt('local-date', '1979-05-27'), dt('local-datetime', '1979-05-28T07:00:00')] });
  ok('d = 1979-05-27 07:32:00z', { d: dt('offset-datetime', '1979-05-27T07:32:00Z') });
  err('d = 1979-05-27 7', 1);
  err('d = 1979-05-27 x', 1);
  err('d = 1979-05-27  07:32:00', 1);
  err('d = 1979-05-27 07:32', 1);
});

test('29: anything else made of value characters is an error', () => {
  for (const bad of ['1979-05-27T07:32:00Zjunk', '1:2', '1-2', '0x1g', '1e5x', '12abc', '-', '+-1', '.', ':', '1979-05-27-01', 'e5', '1.2.3']) err(`v = ${bad}`, 1);
  err('v = $', 1);
});

test('30: the shape of date and time values', () => {
  const v = val('1979-05-27 07:32:00.50z');
  assert.deepStrictEqual(v, { type: 'offset-datetime', value: '1979-05-27T07:32:00.50Z' });
  assert.strictEqual(Object.getPrototypeOf(v), Object.prototype);
  assert.deepStrictEqual(Object.keys(v).sort(), ['type', 'value']);
  assert.deepStrictEqual(val('1979-05-27t07:32:00'), dt('local-datetime', '1979-05-27T07:32:00'));
  assert.deepStrictEqual(val('1979-05-27t07:32:00.000z'), dt('offset-datetime', '1979-05-27T07:32:00.000Z'));
  assert.deepStrictEqual(val('1979-05-27T07:32:00-00:00'), dt('offset-datetime', '1979-05-27T07:32:00-00:00'));
});

// --- arrays and inline tables ---

test('31: arrays', () => {
  ok('a = [ 1, 2.5, "x", [true], { k = 1 }, 1979-05-27 ]', { a: [1, 2.5, 'x', [true], { k: 1 }, dt('local-date', '1979-05-27')] });
  ok('a = [\n  1, # one\n  2,\n\n  # comment line\n  3,\n]\nb = 1', { a: [1, 2, 3], b: 1 });
  ok('a = [ ]\nb = [\n]\nc = [ # c\n]\nd = [[], [[]]]', { a: [], b: [], c: [], d: [[], [[]]] });
  ok('a = [1\n,2\n,]', { a: [1, 2] });
  ok('a = ["""x\ny""", \'\'\'z\'\'\']', { a: ['x\ny', 'z'] });
  err('a = [,]', 1);
  err('a = [1,,2]', 1);
  err('a = [1 2]', 1);
  err('a = [\n1\n2\n]', 3);
  err('a = [\n1,\n', 3);
  err('a = [1,\n2', 2);
  err('a = [1,\n2,\n# c', 3);
});

test('32: inline tables', () => {
  ok('p = { x = 1, y = "two", z.w = true }', { p: { x: 1, y: 'two', z: { w: true } } });
  ok('p = {}\nq = {   }\nr = { a = { b = { c = [1, { d = 2 }] } } }', { p: {}, q: {}, r: { a: { b: { c: [1, { d: 2 }] } } } });
  ok('p = { a = [\n1,\n2 # c\n], b = """x\ny""" }\nq = 1', { p: { a: [1, 2], b: 'x\ny' }, q: 1 });
  ok('p = { a.b = 1, a.c = 2 }', { p: { a: { b: 1, c: 2 } } });
  err('p = { a = 1, }', 1);
  err('p = { a = 1\n}', 1);
  err('p = {\na = 1 }', 1);
  err('p = { a = 1 # c\n}', 1);
  err('p = { a = 1 b = 2 }', 1);
  err('p = { a = 1, a = 2 }', 1);
  err('p = { a.b = 1, a = 2 }', 1);
  err('p = { a = {}, a.b = 1 }', 1);
  err('p = { a = 1', 1);
  err('x = 1\np = { a = [\n1,\n2], a = 3 }', 4);
  err('p = { a = [\n1,\n2, }', 3);
});

test('33: inline tables are complete; key = [...] arrays are static', () => {
  err('a = { b = 1 }\na.c = 2', 2);
  err('a = { b = 1 }\n[a]', 2);
  err('a = { b = 1 }\n[a.c]', 2);
  err('a = { b = { c = 1 } }\n[a.b.d]', 2);
  err('a = { b = { c = 1 } }\na.b.d = 2', 2);
  err('a = { b = 1 }\n[[a.c]]', 2);
  err('a = [ { b = 1 } ]\n[[a]]', 2);
  err('a = []\n[[a]]', 2);
  err('a = [ { b = 1 } ]\n[a.c]', 2);
  err('a = [ { b = 1 } ]\n[a]', 2);
  err('[t]\na = {}\n[t.a.b]', 3);
});

// --- tables ---

test('34: table headers', () => {
  ok('[a]\nx = 1\n[b . "c d" . \'e\']\ny = 2\n[ f ]', { a: { x: 1 }, b: { 'c d': { e: { y: 2 } } }, f: {} });
  ok('[x.y.z.w]\n[x]\na = 1\n[x.y]\nb = 2', { x: { a: 1, y: { b: 2, z: { w: {} } } } });
  ok('[fruit]\napple.color = "red"\napple.taste.sweet = true\n[fruit.apple.texture]\nsmooth = true', { fruit: { apple: { color: 'red', taste: { sweet: true }, texture: { smooth: true } } } });
  ok('a.b.c = 1\n[a.b.d]\ne = 2', { a: { b: { c: 1, d: { e: 2 } } } });
  err('[fruit]\napple.color = "red"\n[fruit.apple]', 3);
  err('[fruit]\napple.taste.sweet = true\n[fruit.apple.taste]', 3);
  err('a = 1\n[a.b]', 2);
  err('a = 1\n[a]', 2);
  err('[a]\nb = 1\n[a.b.c]', 3);
  err('[]', 1);
  err('[a', 1);
  err('[a\n]', 1);
  err('[a.]', 1);
  err('[a b]', 1);
  err('a = 1\n[b', 2);
  err('[[a]]\n[a]', 2);
  err('[x]\n[x.y]\n[x]', 3);
});

test('35: arrays of tables', () => {
  ok('[[p]]\nn = 1\n[[p]]\n[[p]]\nn = 3', { p: [{ n: 1 }, {}, { n: 3 }] });
  ok('[[f]]\nname = "apple"\n[f.physical]\ncolor = "red"\n[[f.variety]]\nname = "red delicious"\n[[f.variety]]\nname = "granny smith"\n[[f]]\nname = "banana"\n[[f.variety]]\nname = "plantain"', {
    f: [
      { name: 'apple', physical: { color: 'red' }, variety: [{ name: 'red delicious' }, { name: 'granny smith' }] },
      { name: 'banana', variety: [{ name: 'plantain' }] },
    ],
  });
  ok('[[a.b]]\nx = 1\n[a]\ny = 2\n[[a.b]]', { a: { b: [{ x: 1 }, {}], y: 2 } });
  ok('[[ a . b ]]', { a: { b: [{}] } });
  ok('[[a]]\nb.c = 1\n[[a]]\nb.c = 2', { a: [{ b: { c: 1 } }, { b: { c: 2 } }] });
  err('[a]\n[[a]]', 2);
  err('[a.b]\n[[a]]', 2);
  err('a.b = 1\n[[a]]', 2);
  err('[[a]]\n[a.b]\n[a.b]', 3);
  err('[ [a] ]', 1);
  err('[[a] ]', 1);
  err('[ [a]]', 1);
  err('[[a]', 1);
  err('[[a]]]', 1);
  err('[[]]', 1);
  ok('[[a]]\n[a.b]\n[[a]]\n[a.b]', { a: [{ b: {} }, { b: {} }] });
});

test('36: dotted keys only extend tables made by dotted keys', () => {
  ok('a.b.c = 1\na.b.d = 2\na.e = 3', { a: { b: { c: 1, d: 2 }, e: 3 } });
  ok('[t]\nx.y = 1\nx.z = 2', { t: { x: { y: 1, z: 2 } } });
  err('[a.b]\n[a]\nb.c = 1', 3);
  err('[a.b.c]\nz = 9\n[a]\nb.c.t = 1', 4);
  ok('[a.b.c]\n[a]\nb.d = 1', { a: { b: { c: {}, d: 1 } } });
  ok('[a.b.c]\n[a]\nb.d = 1\nb.e.f = 2\n[a.b.x]', { a: { b: { c: {}, d: 1, e: { f: 2 }, x: {} } } });
  err('[a.b.c]\n[a]\nb.d = 1\n[a.b]', 4);
  err('[a.b.c]\n[a]\nb.c.d = 1', 3);
  err('[[a.b]]\n[a]\nb.c = 1', 3);
  err('[[a.b]]\n[a]\nb.x = 1', 3);
  err('a = 1\na.b = 2', 2);
  err('a = "x"\na.b.c = 2', 2);
  err('a = []\na.b = 2', 2);
  ok('[a]\n[b]\na.x = 1', { a: {}, b: { a: { x: 1 } } });
});

test('37: a key may be set only once', () => {
  err('a = 1\na = 2', 2);
  err('a = 1\na = 1', 2);
  err('t.x = 1\nt = 2', 2);
  err('a = {}\na.b = 1', 2);
  err('a.b = 1\na.b = 2', 2);
  err('a.b = 1\na = {}', 2);
  err('[t]\nx = 1\ny = 2\nx = 3', 4);
  err('[[t]]\nx = 1\nx = 2', 3);
  ok('[[t]]\nx = 1\n[[t]]\nx = 2', { t: [{ x: 1 }, { x: 2 }] });
});

test('38: no table is defined twice', () => {
  err('[a]\n[a]', 2);
  err('[a]\nx = 1\n[b]\n[a]', 4);
  err('[a.b]\n[a.b]', 2);
  err('[ a ]\n["a"]', 2);
  err("[a.'b']\n[a.b]", 2);
  err('a.b = 1\n[a]', 2);
  err('a = {}\n[a]', 2);
  err('[x.y]\n[x]\n[x]', 3);
  ok('[a.b]\n[a]', { a: { b: {} } });
});

// --- which error, which line ---

test('39: the first error in reading order; a pair is checked after its value', () => {
  err('a = 1\na = [\n1,\n2\n] junk', 2);
  err('a = 1\na = [\n1\n2]', 4);
  err('a = 1\na = 01', 2);
  err('a = 1 x\na = 2', 1);
  err('[a]\n[a] x', 2);
  err('a = 1\na = """\nx\n\\q"""', 4);
  err('a = {}\na.b = [\n1,\n2 2]', 4);
  err('a = {}\na.b = [\n1,\n2]', 2);
  err('x = [\n{ b = 1, b = 2 },\n3 4\n]', 2);
  err('p = { a = 1, a = [\n1 2] }', 2);
  err('p = { a = 1, a = [\n1, 2] }', 1);
  err('[a]\nb = 1\n[a.b]\n# \u0001', 3);
  err('t = 1\n[t]\n\u0001', 2);
});

test('40: the line of each kind of error', () => {
  err('a = 1\n\nb = 1979-02-30', 3);
  err('s = """\nok\nok \\uZZZZ\n"""', 3);
  err('s = """\nok\n\u0007"""', 3);
  err('a = [\n1,\n2', 3);
  err('a = [\n1,\n2\n', 4);
  err('s = """\n', 2);
  err("s = '''\na\n\n", 4);
  err('p = { a = 1', 1);
  err('x = 1\n[t', 2);
  err('x = 1\n[t\n', 2);
  err('x = 1\nkey', 2);
  err('x = 1\nkey\n\n', 2);
  err('x = 1\na.b', 2);
  err('x = 1\na = ', 2);
  err('a = [\n1,\n2,\n]\n\n\nb = 1 2', 7);
  err('a = [\n"x",\n"y\n"]', 3);
  err('a = 1\n\n\nb = """\n\n', 6);
});
