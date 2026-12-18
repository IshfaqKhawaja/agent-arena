'use strict';
// Formula tokens: { type, value }.
const { colToNum } = require('./address');

const OPS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', ':', '(', ')', ','];

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    let m;
    if ((m = /^\d+(\.\d+)?/.exec(rest))) {
      tokens.push({ type: 'number', value: Number(m[0]) });
      i += m[0].length;
    } else if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new SyntaxError('unterminated string');
      tokens.push({ type: 'string', value: src.slice(i + 1, end) });
      i = end + 1;
    } else if ((m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest))) {
      const w = m[0];
      i += w.length;
      const r = /^([A-Za-z]+)(\d+)$/.exec(w);
      if (src[i] === '(') tokens.push({ type: 'func', value: w.toUpperCase() });
      else if (/^(true|false)$/i.test(w)) tokens.push({ type: 'bool', value: w.toUpperCase() === 'TRUE' });
      else if (r) tokens.push({ type: 'ref', value: { col: colToNum(r[1]), row: Number(r[2]) } });
      else tokens.push({ type: 'name', value: w });
    } else {
      const op = OPS.find((o) => rest.startsWith(o));
      if (!op) throw new SyntaxError(`unexpected character ${c}`);
      tokens.push({ type: 'op', value: op });
      i += op.length;
    }
  }
  return tokens;
}

module.exports = { tokenize };
