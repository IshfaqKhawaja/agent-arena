'use strict';
const { FilterSyntaxError } = require('./errors');

const KEYWORDS = new Set(['and', 'or', 'not']);

/** Tokens: { type: 'word' | 'keyword' | 'number' | 'string' | 'op' | '(' | ')', value } */
function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '(' || c === ')') {
      tokens.push({ type: c, value: c });
      i++;
    } else if (c === '=' || c === '<' || c === '>') {
      tokens.push({ type: 'op', value: c });
      i++;
    } else if (c === '!' && src[i + 1] === '=') {
      tokens.push({ type: 'op', value: '!=' });
      i += 2;
    } else if (/[0-9]/.test(c)) {
      let j = i;
      while (/[0-9]/.test(src[j] || '')) j++;
      tokens.push({ type: 'number', value: Number(src.slice(i, j)) });
      i = j;
    } else if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new FilterSyntaxError('unterminated string');
      tokens.push({ type: 'string', value: src.slice(i + 1, end) });
      i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (/[A-Za-z0-9_.]/.test(src[j] || '')) j++;
      const word = src.slice(i, j);
      tokens.push({ type: KEYWORDS.has(word) ? 'keyword' : 'word', value: word });
      i = j;
    } else {
      throw new FilterSyntaxError(`unexpected character ${c}`);
    }
  }
  return tokens;
}

module.exports = { tokenize };
