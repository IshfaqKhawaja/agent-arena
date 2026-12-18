'use strict';
// Reference implementation of the TOML subset, used only by the hidden tests.
// ---- errors.js

/** A TOML document that cannot be read. `line` is the 1-based line where the error was found. */
class TomlError extends Error {
  constructor(message, line) {
    super(`${message} (line ${line})`);
    this.name = 'TomlError';
    this.line = line;
  }
}


// ---- toml.js

// A TOML subset parser. The document is read once from start to end; the first error found is
// thrown as a TomlError with the 1-based line where it was found.

const MAX_INT = 2n ** 63n - 1n;
const MIN_INT = -(2n ** 63n);
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const isBareKeyChar = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_' || c === '-';
const isValueChar = (c) => isBareKeyChar(c) || c === '+' || c === '.' || c === ':';
const isHex = (c) => /^[0-9A-Fa-f]$/.test(c);
const isControl = (c) => {
  const n = c.charCodeAt(0);
  return (n < 0x20 && c !== '\t') || n === 0x7f;
};

/** Sets an own enumerable property, also for keys such as __proto__. */
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
}
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function daysIn(year, month) {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parse(text) {
  if (typeof text !== 'string') throw new TypeError('parse expects a string');
  const src = text;
  const len = src.length;
  let pos = 0;

  const lineAt = (p) => {
    let n = 1;
    for (let i = 0; i < p && i < len; i++) if (src[i] === '\n') n++;
    return n;
  };
  const fail = (p, msg) => {
    throw new TomlError(msg, lineAt(p));
  };
  const failEnd = (msg) => fail(len, msg);

  // Kinds: tables 'implicit' | 'header' | 'dotted' | 'inline' | 'element'; arrays 'aot' | 'static'.
  const kind = new WeakMap();
  const newTable = (k) => {
    const t = {};
    kind.set(t, k);
    return t;
  };
  const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && kind.has(v) && kind.get(v) !== 'date';

  const root = newTable('header');
  let current = root;

  // ---- low-level reading

  const skipWs = () => {
    while (pos < len && (src[pos] === ' ' || src[pos] === '\t')) pos++;
  };
  /** At a line end (LF or CRLF)? Returns its length, or 0. */
  const newlineLen = (p) => (src[p] === '\n' ? 1 : src[p] === '\r' && src[p + 1] === '\n' ? 2 : 0);
  const readComment = () => {
    // at '#'
    pos++;
    while (pos < len) {
      const c = src[pos];
      if (c === '\n') return;
      if (c === '\r') {
        if (src[pos + 1] === '\n') return;
        fail(pos, 'a carriage return must be followed by a line feed');
      }
      if (isControl(c)) fail(pos, 'control character in a comment');
      pos++;
    }
  };
  /** After a pair or header: whitespace, an optional comment, then a line end or the end. */
  const endOfLine = () => {
    skipWs();
    if (pos < len && src[pos] === '#') readComment();
    if (pos >= len) return;
    const nl = newlineLen(pos);
    if (!nl) fail(pos, `unexpected ${JSON.stringify(src[pos])} after the value`);
    pos += nl;
  };
  /** Whitespace, line breaks and comments (inside arrays). */
  const skipWsNlComments = () => {
    for (;;) {
      skipWs();
      if (pos >= len) return;
      const nl = newlineLen(pos);
      if (nl) {
        pos += nl;
        continue;
      }
      if (src[pos] === '#') {
        readComment();
        continue;
      }
      return;
    }
  };

  // ---- strings

  const readEscape = (start) => {
    // pos at the character after the backslash
    if (pos >= len) failEnd('unterminated string');
    const c = src[pos];
    const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
    if (hasOwn(simple, c)) {
      pos++;
      return simple[c];
    }
    if (c === 'u' || c === 'U') {
      const n = c === 'u' ? 4 : 8;
      const hex = src.slice(pos + 1, pos + 1 + n);
      if (hex.length < n || ![...hex].every(isHex)) fail(start, 'invalid unicode escape');
      const cp = parseInt(hex, 16);
      if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) fail(start, 'escape is not a Unicode scalar value');
      pos += 1 + n;
      return String.fromCodePoint(cp);
    }
    fail(start, `invalid escape \\${c}`);
  };

  const readBasic = () => {
    // at the opening quote
    pos++;
    let out = '';
    for (;;) {
      if (pos >= len) failEnd('unterminated string');
      const c = src[pos];
      if (c === '"') {
        pos++;
        return out;
      }
      if (c === '\\') {
        const start = pos;
        pos++;
        out += readEscape(start);
        continue;
      }
      if (c === '\n' || (c === '\r' && src[pos + 1] === '\n')) fail(pos, 'unterminated string');
      if (c === '\r') fail(pos, 'a carriage return must be followed by a line feed');
      if (isControl(c)) fail(pos, 'control character in a string');
      out += c;
      pos++;
    }
  };

  const readLiteral = () => {
    pos++;
    let out = '';
    for (;;) {
      if (pos >= len) failEnd('unterminated string');
      const c = src[pos];
      if (c === "'") {
        pos++;
        return out;
      }
      if (c === '\n' || (c === '\r' && src[pos + 1] === '\n')) fail(pos, 'unterminated string');
      if (c === '\r') fail(pos, 'a carriage return must be followed by a line feed');
      if (isControl(c)) fail(pos, 'control character in a string');
      out += c;
      pos++;
    }
  };

  const readMultiline = (q, escapes) => {
    // at the opening delimiter
    pos += 3;
    const nl = newlineLen(pos);
    if (nl) pos += nl;
    let out = '';
    for (;;) {
      if (pos >= len) failEnd('unterminated multi-line string');
      const c = src[pos];
      if (c === q) {
        let n = 0;
        while (src[pos + n] === q) n++;
        if (n >= 3) {
          if (n > 5) fail(pos, 'too many quotes');
          out += q.repeat(n - 3);
          pos += n;
          return out;
        }
        out += q.repeat(n);
        pos += n;
        continue;
      }
      if (escapes && c === '\\') {
        const start = pos;
        let p = pos + 1;
        while (p < len && (src[p] === ' ' || src[p] === '\t')) p++;
        if (newlineLen(p)) {
          // line-ending backslash
          pos = p;
          for (;;) {
            const k = newlineLen(pos);
            if (k) pos += k;
            else if (src[pos] === ' ' || src[pos] === '\t') pos++;
            else break;
          }
          continue;
        }
        if (p > pos + 1) {
          if (p >= len) failEnd('unterminated multi-line string');
          fail(start, 'invalid escape: a backslash followed by whitespace');
        }
        pos++;
        out += readEscape(start);
        continue;
      }
      const k = newlineLen(pos);
      if (k) {
        out += '\n';
        pos += k;
        continue;
      }
      if (c === '\r') fail(pos, 'a carriage return must be followed by a line feed');
      if (isControl(c)) fail(pos, 'control character in a string');
      out += c;
      pos++;
    }
  };

  // ---- keys

  const readKeyPart = () => {
    if (pos >= len) failEnd('a key is missing');
    const c = src[pos];
    if (c === '"') {
      if (src.startsWith('"""', pos)) fail(pos, 'a multi-line string cannot be a key');
      return readBasic();
    }
    if (c === "'") {
      if (src.startsWith("'''", pos)) fail(pos, 'a multi-line string cannot be a key');
      return readLiteral();
    }
    if (!isBareKeyChar(c)) fail(pos, `unexpected ${JSON.stringify(c)} where a key was expected`);
    const start = pos;
    while (pos < len && isBareKeyChar(src[pos])) pos++;
    return src.slice(start, pos);
  };
  const readKey = () => {
    const parts = [readKeyPart()];
    for (;;) {
      const save = pos;
      skipWs();
      if (src[pos] === '.') {
        pos++;
        skipWs();
        parts.push(readKeyPart());
      } else {
        pos = save;
        return parts;
      }
    }
  };

  // ---- values

  const scalar = (tok, start) => {
    const bad = () => fail(start, `invalid value ${JSON.stringify(tok)}`);
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    let m;
    if ((m = /^([+-]?)(inf|nan)$/.exec(tok))) return m[2] === 'nan' ? NaN : m[1] === '-' ? -Infinity : Infinity;
    const int = (big) => {
      if (big > MAX_INT || big < MIN_INT) fail(start, 'integer out of range');
      return big > SAFE || big < -SAFE ? big : Number(big);
    };
    if (/^0x[0-9A-Fa-f](_?[0-9A-Fa-f])*$/.test(tok)) return int(BigInt('0x' + tok.slice(2).replace(/_/g, '')));
    if (/^0o[0-7](_?[0-7])*$/.test(tok)) return int(BigInt('0o' + tok.slice(2).replace(/_/g, '')));
    if (/^0b[01](_?[01])*$/.test(tok)) return int(BigInt('0b' + tok.slice(2).replace(/_/g, '')));
    if (/^[+-]?(0|[1-9](_?\d)*)$/.test(tok)) return int(BigInt(tok.replace(/_/g, '').replace(/^\+/, '')));
    if ((m = /^[+-]?(0|[1-9](_?\d)*)(\.\d(_?\d)*)?([eE][+-]?\d(_?\d)*)?$/.exec(tok)) && (m[3] || m[5])) return Number(tok.replace(/_/g, ''));
    const D = '(\\d{4})-(\\d{2})-(\\d{2})';
    const T = '(\\d{2}):(\\d{2}):(\\d{2})(\\.\\d+)?';
    const checkDate = (y, mo, d) => {
      if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) bad();
    };
    const checkTime = (h, mi, s) => {
      if (h > 23 || mi > 59 || s > 59) bad();
    };
    if ((m = new RegExp(`^${D}[Tt ]${T}([Zz]|[+-]\\d{2}:\\d{2})?$`).exec(tok))) {
      checkDate(+m[1], +m[2], +m[3]);
      checkTime(+m[4], +m[5], +m[6]);
      let off = m[8];
      if (off) {
        if (off === 'z') off = 'Z';
        if (off !== 'Z' && (+off.slice(1, 3) > 23 || +off.slice(4, 6) > 59)) bad();
      }
      const value = `${tok.slice(0, 10)}T${tok.slice(11, tok.length - (m[8] ? m[8].length : 0))}${off || ''}`;
      return { type: off ? 'offset-datetime' : 'local-datetime', value };
    }
    if ((m = new RegExp(`^${D}$`).exec(tok))) {
      checkDate(+m[1], +m[2], +m[3]);
      return { type: 'local-date', value: tok };
    }
    if ((m = new RegExp(`^${T}$`).exec(tok))) {
      checkTime(+m[1], +m[2], +m[3]);
      return { type: 'local-time', value: tok };
    }
    return bad();
  };

  const readArray = () => {
    pos++; // [
    const arr = [];
    kind.set(arr, 'static');
    for (;;) {
      skipWsNlComments();
      if (pos >= len) failEnd('unterminated array');
      if (src[pos] === ']') {
        pos++;
        return arr;
      }
      arr.push(readValue());
      skipWsNlComments();
      if (pos >= len) failEnd('unterminated array');
      if (src[pos] === ',') {
        pos++;
        continue;
      }
      if (src[pos] === ']') {
        pos++;
        return arr;
      }
      fail(pos, `unexpected ${JSON.stringify(src[pos])} in an array`);
    }
  };

  const freeze = (v) => {
    if (Array.isArray(v)) v.forEach(freeze);
    else if (isTable(v)) {
      kind.set(v, 'inline');
      for (const k of Object.keys(v)) freeze(v[k]);
    }
  };

  const readInline = () => {
    const open = pos;
    pos++; // {
    const t = newTable('dotted');
    skipWs();
    if (pos < len && src[pos] === '}') {
      pos++;
      freeze(t);
      return t;
    }
    for (;;) {
      skipWs();
      const keyStart = pos;
      const key = readKey();
      skipWs();
      if (pos >= len) failEnd('unterminated inline table');
      if (src[pos] !== '=') fail(pos, `expected = after a key`);
      pos++;
      skipWs();
      const value = readValue();
      insertPair(t, key, value, keyStart);
      skipWs();
      if (pos >= len) failEnd('unterminated inline table');
      if (src[pos] === ',') {
        pos++;
        continue;
      }
      if (src[pos] === '}') {
        pos++;
        freeze(t);
        return t;
      }
      fail(pos, `unexpected ${JSON.stringify(src[pos])} in an inline table`);
    }
    // eslint-disable-next-line no-unreachable
    return open;
  };

  function readValue() {
    if (pos >= len) failEnd('a value is missing');
    const c = src[pos];
    if (c === '"') return src.startsWith('"""', pos) ? readMultiline('"', true) : readBasic();
    if (c === "'") return src.startsWith("'''", pos) ? readMultiline("'", false) : readLiteral();
    if (c === '[') return readArray();
    if (c === '{') return readInline();
    if (!isValueChar(c)) fail(pos, `unexpected ${JSON.stringify(c)} where a value was expected`);
    const start = pos;
    while (pos < len && isValueChar(src[pos])) pos++;
    if (/^\d{4}-\d{2}-\d{2}$/.test(src.slice(start, pos)) && src[pos] === ' ' && /[0-9]/.test(src[pos + 1] || '')) {
      pos++;
      while (pos < len && isValueChar(src[pos])) pos++;
    }
    return scalar(src.slice(start, pos), start);
  }

  // ---- building the document

  /** key = value in table t (rules 36-37); errors at the key's line. */
  function insertPair(t, parts, value, keyStart) {
    let tbl = t;
    for (const part of parts.slice(0, -1)) {
      if (!hasOwn(tbl, part)) {
        const n = newTable('dotted');
        setOwn(tbl, part, n);
        tbl = n;
        continue;
      }
      const v = tbl[part];
      if (isTable(v) && (kind.get(v) === 'dotted' || kind.get(v) === 'implicit')) {
        kind.set(v, 'dotted'); // a table created implicitly is now one created by a dotted key
        tbl = v;
      } else fail(keyStart, `cannot add keys to ${JSON.stringify(part)} with a dotted key`);
    }
    const last = parts[parts.length - 1];
    if (hasOwn(tbl, last)) fail(keyStart, `key ${JSON.stringify(last)} is defined twice`);
    setOwn(tbl, last, value);
  }

  /** Walks the parts of a header before the last one (rules 34-35). */
  function walkHeader(parts, at) {
    let tbl = root;
    for (const part of parts) {
      if (!hasOwn(tbl, part)) {
        const n = newTable('implicit');
        setOwn(tbl, part, n);
        tbl = n;
        continue;
      }
      const v = tbl[part];
      if (Array.isArray(v) && kind.get(v) === 'aot') tbl = v[v.length - 1];
      else if (isTable(v) && kind.get(v) !== 'inline') tbl = v;
      else fail(at, `${JSON.stringify(part)} is not a table`);
    }
    return tbl;
  }

  function readHeader() {
    const at = pos;
    const aot = src[pos + 1] === '[';
    pos += aot ? 2 : 1;
    skipWs();
    const parts = readKey();
    skipWs();
    if (pos >= len) failEnd('unterminated table header');
    if (aot) {
      if (!(src[pos] === ']' && src[pos + 1] === ']')) fail(src[pos] === ']' ? pos + 1 : pos, 'expected ]] to end the header');
      pos += 2;
    } else {
      if (src[pos] !== ']') fail(pos, 'expected ] to end the header');
      pos++;
    }
    const parent = walkHeader(parts.slice(0, -1), at);
    const last = parts[parts.length - 1];
    if (aot) {
      if (!hasOwn(parent, last)) {
        const arr = [];
        kind.set(arr, 'aot');
        setOwn(parent, last, arr);
      }
      const arr = parent[last];
      if (!(Array.isArray(arr) && kind.get(arr) === 'aot')) fail(at, `${JSON.stringify(last)} is not an array of tables`);
      const el = newTable('element');
      arr.push(el);
      current = el;
    } else {
      if (!hasOwn(parent, last)) {
        const n = newTable('header');
        setOwn(parent, last, n);
        current = n;
      } else {
        const v = parent[last];
        if (isTable(v) && kind.get(v) === 'implicit') {
          kind.set(v, 'header');
          current = v;
        } else fail(at, `table ${JSON.stringify(last)} is defined twice`);
      }
    }
    endOfLine();
  }

  while (pos < len) {
    skipWs();
    if (pos >= len) break;
    const nl = newlineLen(pos);
    if (nl) {
      pos += nl;
      continue;
    }
    const c = src[pos];
    if (c === '#') {
      readComment();
      continue;
    }
    if (c === '[') {
      readHeader();
      continue;
    }
    if (c === '\r') fail(pos, 'a carriage return must be followed by a line feed');
    const keyStart = pos;
    const key = readKey();
    skipWs();
    if (pos >= len) failEnd('expected = after a key');
    if (src[pos] !== '=') fail(pos, 'expected = after a key');
    pos++;
    skipWs();
    const value = readValue();
    insertPair(current, key, value, keyStart);
    endOfLine();
  }
  return root;
}


// ---- stringify.js
const { stringify } = (() => {

// Writes a table as TOML text in the standard layout (rules 41-50).

const DATE_TYPES = new Set(['offset-datetime', 'local-datetime', 'local-date', 'local-time']);
const MAX_INT = 2n ** 63n - 1n;
const MIN_INT = -(2n ** 63n);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const isPlain = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isDateValue = (v) =>
  isPlain(v) && Object.keys(v).length === 2 && hasOwn(v, 'type') && hasOwn(v, 'value') && DATE_TYPES.has(v.type) && typeof v.value === 'string';
const isTable = (v) => isPlain(v) && !isDateValue(v);
const isArrayOfTables = (v) => Array.isArray(v) && v.length > 0 && v.every(isTable);

function checkSurrogates(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) throw new TypeError('a string with an unpaired surrogate');
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new TypeError('a string with an unpaired surrogate');
  }
}

const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f]/;
const ESC = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r' };

function formatString(s) {
  checkSurrogates(s);
  if (/["\\]/.test(s) && !s.includes("'") && !CONTROL_BUT_TAB.test(s)) return `'${s}'`;
  let out = '"';
  for (const ch of s) {
    if (hasOwn(ESC, ch)) out += ESC[ch];
    else if (CONTROL_BUT_TAB.test(ch)) out += '\\u' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

const formatKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : formatString(k));

function formatNumber(n) {
  if (Number.isNaN(n)) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Object.is(n, -0)) return '-0.0';
  if (Number.isInteger(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return String(n);
  const s = String(n);
  return /[.e]/.test(s) ? s : `${s}.0`;
}

function inline(v) {
  if (typeof v === 'string') return formatString(v);
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'bigint') {
    if (v > MAX_INT || v < MIN_INT) throw new TypeError('integer out of range');
    return String(v);
  }
  if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`;
  if (isDateValue(v)) return v.value;
  if (isTable(v)) {
    const keys = Object.keys(v);
    return keys.length ? `{ ${keys.map((k) => `${formatKey(k)} = ${inline(v[k])}`).join(', ')} }` : '{}';
  }
  throw new TypeError(`cannot write ${v === null ? 'null' : typeof v}`);
}

function stringify(root) {
  if (!isTable(root)) throw new TypeError('stringify expects a table');
  const lines = [];
  const header = (text) => {
    if (lines.length) lines.push('');
    lines.push(text);
  };
  const write = (t, path, element) => {
    const keys = Object.keys(t);
    const pairs = keys.filter((k) => !isTable(t[k]) && !isArrayOfTables(t[k]));
    const sections = keys.filter((k) => isTable(t[k]) || isArrayOfTables(t[k]));
    const p = path.map(formatKey).join('.');
    if (element) header(`[[${p}]]`);
    else if (path.length && (pairs.length || !sections.length)) header(`[${p}]`);
    for (const k of pairs) lines.push(`${formatKey(k)} = ${inline(t[k])}`);
    for (const k of sections) {
      const v = t[k];
      if (isTable(v)) write(v, [...path, k], false);
      else for (const el of v) write(el, [...path, k], true);
    }
  };
  write(root, [], false);
  return lines.length ? lines.join('\n') + '\n' : '';
}

return { stringify };
})();

module.exports = { refParse: parse, refStringify: stringify, RefTomlError: TomlError };
