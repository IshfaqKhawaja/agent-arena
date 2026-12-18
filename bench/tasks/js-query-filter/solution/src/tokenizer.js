'use strict';
const { FilterSyntaxError } = require('./errors');

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'contains', 'null', 'true', 'false']);
const isDigit = (c) => c >= '0' && c <= '9';
const isIdentStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c) => isIdentStart(c) || isDigit(c);
const ESCAPES = { '\\': '\\', '"': '"', "'": "'", n: '\n', t: '\t' };

/**
 * Tokens: { type, value, pos } with type one of
 *   'keyword' (value lower-cased), 'path' (value: array of segments), 'number', 'string',
 *   'op' (= != < <= > >=), '(', ')', '[', ']', ','
 */
function tokenize(src) {
  const { tokens, error } = tokenizeUntilError(src);
  if (error) throw error;
  return tokens;
}

/** The tokens up to the first character that cannot be read, and that error (or null). */
function tokenizeUntilError(src) {
  const tokens = [];
  try {
    readTokens(src, tokens);
  } catch (e) {
    if (e instanceof FilterSyntaxError) return { tokens, error: e };
    throw e;
  }
  return { tokens, error: null };
}

function readTokens(src, tokens) {
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    const pos = i;
    if ('()[],'.includes(c)) {
      tokens.push({ type: c, value: c, pos });
      i++;
    } else if (c === '=') {
      tokens.push({ type: 'op', value: '=', pos });
      i++;
    } else if (c === '!' && src[i + 1] === '=') {
      tokens.push({ type: 'op', value: '!=', pos });
      i += 2;
    } else if (c === '<' || c === '>') {
      const op = src[i + 1] === '=' ? c + '=' : c;
      tokens.push({ type: 'op', value: op, pos });
      i += op.length;
    } else if (isDigit(c) || (c === '-' && isDigit(src[i + 1] || ''))) {
      let j = i + 1;
      while (isDigit(src[j] || '')) j++;
      if (src[j] === '.' && isDigit(src[j + 1] || '')) {
        j++;
        while (isDigit(src[j] || '')) j++;
      }
      tokens.push({ type: 'number', value: Number(src.slice(i, j)), pos });
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) throw new FilterSyntaxError('unterminated string', pos);
        const d = src[j];
        if (d === c) break;
        if (d === '\\') {
          const e = src[j + 1];
          if (e !== undefined && e in ESCAPES) {
            s += ESCAPES[e];
            j += 2;
          } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) {
            s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
          } else if (e === undefined) {
            throw new FilterSyntaxError('unterminated string', pos);
          } else throw new FilterSyntaxError('invalid escape', j);
        } else {
          s += d;
          j++;
        }
      }
      tokens.push({ type: 'string', value: s, pos });
      i = j + 1;
    } else if (isIdentStart(c)) {
      const segments = [];
      let j = i;
      for (;;) {
        const start = j;
        while (isIdentPart(src[j] || '')) j++;
        segments.push(src.slice(start, j));
        if (src[j] !== '.') break;
        if (!isIdentStart(src[j + 1] || '')) throw new FilterSyntaxError("unexpected '.'", j);
        j++;
      }
      const word = segments[0].toLowerCase();
      if (segments.length === 1 && KEYWORDS.has(word)) tokens.push({ type: 'keyword', value: word, pos });
      else tokens.push({ type: 'path', value: segments, pos });
      i = j;
    } else {
      throw new FilterSyntaxError(`unexpected character '${c}'`, pos);
    }
  }
  return tokens;
}

module.exports = { tokenize, tokenizeUntilError, KEYWORDS };
