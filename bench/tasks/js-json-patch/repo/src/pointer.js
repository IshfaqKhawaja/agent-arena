'use strict';

/** Split an RFC 6901 JSON Pointer ("/a/b~1c") into its reference tokens (["a", "b/c"]). */
function parsePointer(pointer) {
  if (pointer === '') return [];
  return pointer
    .slice(1)
    .split('/')
    .map((t) => t.replace(/~0/g, '~').replace(/~1/g, '/'));
}

/** The value a list of tokens points at, or undefined. */
function get(doc, tokens) {
  let cur = doc;
  for (const t of tokens) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = Array.isArray(cur) ? cur[Number(t)] : cur[t];
  }
  return cur;
}

module.exports = { parsePointer, get };
