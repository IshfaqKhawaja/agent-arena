'use strict';

/** Split an RFC 6901 JSON Pointer ("/a/b~1c") into its reference tokens (["a", "b/c"]). */
function parsePointer(pointer) {
  if (typeof pointer !== 'string') throw new Error('a pointer must be a string');
  if (pointer === '') return [];
  if (pointer[0] !== '/') throw new Error(`pointer "${pointer}" must start with "/"`);
  return pointer
    .slice(1)
    .split('/')
    .map((t) => {
      if (/~(?![01])/.test(t)) throw new Error(`bad escape in pointer "${pointer}"`);
      return t.replace(/~1/g, '/').replace(/~0/g, '~');
    });
}

/** A pointer for a list of tokens. */
function formatPointer(tokens) {
  return tokens.map((t) => '/' + String(t).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isContainer = (v) => v !== null && typeof v === 'object';

/** An array index token: "0" or digits without a leading zero. */
function arrayIndex(token) {
  if (!/^(0|[1-9]\d*)$/.test(token)) return -1;
  return Number(token);
}

/** The value a list of tokens points at, or undefined when there is none. */
function get(doc, tokens) {
  let cur = doc;
  for (const t of tokens) {
    if (!isContainer(cur)) return undefined;
    if (Array.isArray(cur)) {
      const i = arrayIndex(t);
      if (i < 0 || i >= cur.length) return undefined;
      cur = cur[i];
    } else {
      if (!has(cur, t)) return undefined;
      cur = cur[t];
    }
  }
  return cur;
}

module.exports = { parsePointer, formatPointer, get, has, isContainer, arrayIndex };
