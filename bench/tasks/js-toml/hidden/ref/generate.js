'use strict';
// Seeded generator of TOML documents (mostly well-formed, some with redefinitions) and of broken
// variants of them, used by the randomised hidden test.

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INTS = ['0', '+0', '-0', '1', '-17', '+99', '1_000', '5_349_221', '0xDEAD_beef', '0x00ff', '0o755', '0b1101_0110', '9007199254740991', '9007199254740992', '-9007199254740993', '9223372036854775807', '-9223372036854775808', '0x7FFFFFFFFFFFFFFF', '42', '1_2_3'];
const FLOATS = ['3.14', '-0.0', '+0.0', '0.0', '1e3', '1E-2', '-2.5e+10', '6.626e-34', '1e007', '224_617.445_991', 'inf', '-inf', '+inf', 'nan', '-nan', '1e400', '0e0', '10.0_1'];
const DATES = ['1979-05-27T07:32:00Z', '1979-05-27 07:32:00z', '1979-05-27t00:32:00.999-07:00', '2000-02-29T23:59:59+05:30', '1979-05-27T07:32:00', '1979-05-27 00:32:00.5', '1979-05-27', '2024-02-29', '07:32:00', '00:32:00.999999', '23:59:59'];
const BAD_SCALARS = ['01', '1__0', '0X1', '+0x1', '1.', '.5', 'True', '1979-02-30', '24:00:00', '9223372036854775808', '1e', 'nan1', '07:32', '0b2'];
const BASIC_PIECES = ['a', 'b c', '\\t', '\\n', '\\"', '\\\\', '\\u00e9', '\\U0001F600', 'é', '#', "'", '\t', '\\b', '\\u0000', 'x.y', '='];
const BAD_ESCAPES = ['\\x41', '\\uD800', '\\U00110000', '\\ ', '\\u12'];
const LITERAL_PIECES = ['a', 'C:\\temp', '\\n', '"', '#', '\t', 'é', ' x '];
const ML_PIECES = ['a', '\n', '\r\n', '"', '""', '\\t', '\\\n   ', '\\  \n\n  ', 'é', '\\u0041', ' '];
const KEYS = ['a', 'b', 'c', 'x', 'y', '1', 'true', '_k', 'a-b', '"a"', "'b'", '"x.y"', '""', '"__proto__"', 'constructor', '"é"'];

function generator(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const chance = (p) => r() < p;
  const ws = () => pick(['', ' ', ' ', '  ', '\t']);

  const key = () => {
    const n = chance(0.6) ? 1 : chance(0.7) ? 2 : 3;
    const parts = Array.from({ length: n }, () => pick(KEYS));
    return parts.join(chance(0.7) ? '.' : `${ws()}.${ws()}`);
  };
  const basic = () => {
    let s = '';
    const n = Math.floor(r() * 4);
    for (let i = 0; i < n; i++) s += pick(BASIC_PIECES);
    if (chance(0.03)) s += pick(BAD_ESCAPES);
    return `"${s}"`;
  };
  const literal = () => {
    let s = '';
    const n = Math.floor(r() * 3);
    for (let i = 0; i < n; i++) s += pick(LITERAL_PIECES);
    return `'${s}'`;
  };
  const multiline = (q) => {
    let s = chance(0.5) ? pick(['\n', '\r\n']) : '';
    const n = Math.floor(r() * 5);
    for (let i = 0; i < n; i++) {
      let p = pick(ML_PIECES);
      if (q === "'") p = p.replace(/"/g, "'").replace(/\\/g, '/');
      s += p;
    }
    // a string ending in quotes of its own kind is fine (up to two)
    if (chance(0.2)) s += q.repeat(1 + Math.floor(r() * 2));
    return q.repeat(3) + s + q.repeat(3);
  };
  const string = () => {
    const k = r();
    if (k < 0.4) return basic();
    if (k < 0.65) return literal();
    if (k < 0.85) return multiline('"');
    return multiline("'");
  };
  const value = (depth = 0, inInline = false) => {
    const k = r();
    if (k < 0.2) return pick(INTS);
    if (k < 0.32) return pick(FLOATS);
    if (k < 0.4) return pick(['true', 'false']);
    if (k < 0.47) return pick(DATES);
    if (k < 0.49) return pick(BAD_SCALARS);
    if (k < 0.72 || depth >= 2) return string();
    if (k < 0.88) return array(depth, inInline);
    return inline(depth);
  };
  const array = (depth, inInline) => {
    const n = Math.floor(r() * 4);
    const multi = chance(0.4);
    const items = Array.from({ length: n }, () => value(depth + 1, inInline));
    if (!multi) return `[${ws()}${items.join(`,${ws()}`)}${n && chance(0.2) ? ',' : ''}${ws()}]`;
    const nl = () => (chance(0.3) ? ` # note${chance(0.5) ? ' é' : ''}\n` : '\n');
    let s = '[' + nl();
    items.forEach((it, i) => {
      s += `  ${it}${i < n - 1 || chance(0.4) ? ',' : ''}${nl()}`;
    });
    return s + ']';
  };
  const inline = (depth) => {
    const n = Math.floor(r() * 3);
    const pairs = Array.from({ length: n }, () => `${key()}${ws()}=${ws()}${value(depth + 1, true)}`);
    return `{${ws()}${pairs.join(`,${ws()}`)}${ws()}}`;
  };
  const comment = () => (chance(0.25) ? `${ws()}# ${pick(['c', 'é', 'tab\there', 'a = 1', '[x]'])}` : '');
  const line = () => {
    const k = r();
    if (k < 0.08) return ws() + comment();
    if (k < 0.22) return `${ws()}[${ws()}${key()}${ws()}]${comment()}`;
    if (k < 0.3) return `${ws()}[[${ws()}${key()}${ws()}]]${comment()}`;
    return `${ws()}${key()}${ws()}=${ws()}${value()}${comment()}`;
  };
  const doc = () => {
    const n = 2 + Math.floor(r() * 9);
    const nl = chance(0.2) ? '\r\n' : '\n';
    return Array.from({ length: n }, line).join(nl) + (chance(0.7) ? nl : '');
  };

  const INSERTS = ['"', "'", '[', ']', '{', '}', ',', '=', '#', '\n', '\\', '.', ' ', '\r', '\u0001', 'x', '0', '_', ':', '-', '"""', "'''", '\t'];
  const mutate = (s) => {
    const k = r();
    const i = Math.floor(r() * (s.length + 1));
    if (k < 0.3) return s.slice(0, i) + s.slice(i + 1);
    if (k < 0.65) return s.slice(0, i) + pick(INSERTS) + s.slice(i);
    if (k < 0.8) return s.slice(0, i);
    const lines = s.split('\n');
    const a = Math.floor(r() * lines.length);
    if (k < 0.9) lines.splice(a, 0, lines[Math.floor(r() * lines.length)]);
    else {
      const b = Math.floor(r() * lines.length);
      [lines[a], lines[b]] = [lines[b], lines[a]];
    }
    return lines.join('\n');
  };
  const STR = ['', 'a', 'x y', 'C:\\tmp', 'say "hi"', "it's", 'it\'s "q"', 'tab\t"', 'line\nnext', '\u0001', '\u007f', 'é', '😀', '\ud800', 'a.b', '#', '-', '1', '__proto__', 'type', 'value'];
  const KEY = ['a', 'b', 'k-1', '2', '10', '', 'x y', 'a.b', 'é', 'say "hi"', "it's", '__proto__', 'type', 'value', 'tab\tk'];
  const DATE_VALUES = [
    { type: 'local-date', value: '2020-01-01' },
    { type: 'offset-datetime', value: '1979-05-27T07:32:00Z' },
    { type: 'local-time', value: '07:32:00' },
    { type: 'local-datetime', value: 'x' },
  ];
  /** A random JS value for stringify; mostly accepted ones. */
  const jsValue = (depth = 0) => {
    const k = r();
    if (k < 0.15) return pick([0, 1, -7, 42, 1.5, -0, 1e21, 1e-7, 2 ** 53, 2 ** 53 - 1, 2 ** 60, NaN, Infinity, -Infinity, 0.1, -2.5e-8]);
    if (k < 0.2) return pick([5n, -(2n ** 63n), 2n ** 63n - 1n, 9007199254740993n]);
    if (k < 0.37) return pick(STR);
    if (k < 0.42) return pick([true, false]);
    if (k < 0.48) return { ...pick(DATE_VALUES) };
    if (k < 0.5) return pick([{ type: 'local-date', value: 1 }, { type: 'day', value: 'x' }, { type: 'local-date', value: 'x', extra: 1 }]);
    if (k < 0.505) return pick([null, undefined, 2n ** 64n, new Date(0)]);
    if (depth >= 3) return pick(STR);
    if (k < 0.65) {
      const n = Math.floor(r() * 4);
      const allTables = chance(0.5);
      return Array.from({ length: n }, () => (allTables ? jsTable(depth + 1) : jsValue(depth + 1)));
    }
    return jsTable(depth + 1);
  };
  const jsTable = (depth = 0) => {
    const t = {};
    const n = Math.floor(r() * (depth === 0 ? 6 : 4));
    for (let i = 0; i < n; i++) Object.defineProperty(t, pick(KEY), { value: jsValue(depth), enumerable: true, writable: true, configurable: true });
    return t;
  };
  return { doc, mutate, chance, jsTable };
}

module.exports = { generator };
