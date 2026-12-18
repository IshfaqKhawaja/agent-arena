'use strict';
// Formula tokens. Positions are indexes into the formula text (after the '=' when offset is 1).
const { MAX_ROW, colToNum } = require('./address');
const { ERROR_CODES } = require('./values');

/** A formula that cannot be read. */
class ReadError extends Error {}

const NUMBER = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/;
const WORD = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const REF = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/;
const OPS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', ':', '(', ')', ','];

/**
 * Tokens { type, value, start, end }; type: number, string, error, bool, ref (value: a reference),
 * name, func (value: upper-cased name), op (value: the operator text).
 */
function tokenize(src, offset = 0) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ') {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const start = i + offset;
    let m;
    if ((m = NUMBER.exec(rest))) {
      tokens.push({ type: 'number', value: Number(m[0]), start, end: start + m[0].length });
      i += m[0].length;
    } else if (c === '"') {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) throw new ReadError('unterminated string');
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            s += '"';
            j += 2;
            continue;
          }
          break;
        }
        s += src[j++];
      }
      tokens.push({ type: 'string', value: s, start, end: j + 1 + offset });
      i = j + 1;
    } else if (c === '#') {
      const code = ERROR_CODES.find((e) => rest.startsWith(e));
      if (!code) throw new ReadError('unknown error literal');
      tokens.push({ type: 'error', value: code, start, end: start + code.length });
      i += code.length;
    } else if ((m = WORD.exec(rest))) {
      const w = m[0];
      const end = start + w.length;
      i += w.length;
      if (src[i] === '(') tokens.push({ type: 'func', value: w.toUpperCase(), start, end });
      else if (/^(true|false)$/i.test(w)) tokens.push({ type: 'bool', value: w.toUpperCase() === 'TRUE', start, end });
      else {
        const r = REF.exec(w);
        if (r && Number(r[4]) <= MAX_ROW) {
          tokens.push({
            type: 'ref',
            value: { absCol: r[1] === '$', col: colToNum(r[2]), absRow: r[3] === '$', row: Number(r[4]) },
            start,
            end,
          });
        } else if (w.includes('$')) throw new ReadError('bad reference');
        else tokens.push({ type: 'name', value: w, start, end });
      }
    } else {
      const op = OPS.find((o) => rest.startsWith(o));
      if (!op) throw new ReadError(`unexpected character ${c}`);
      tokens.push({ type: 'op', value: op, start, end: start + op.length });
      i += op.length;
    }
  }
  return tokens;
}

module.exports = { tokenize, ReadError };
