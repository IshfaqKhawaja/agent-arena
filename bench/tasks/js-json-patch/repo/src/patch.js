'use strict';
const { parsePointer, get } = require('./pointer');

/** Apply an RFC 6902 JSON Patch to a document and return the result. */
function apply(document, patch) {
  let doc = document;
  for (const op of patch) {
    const tokens = parsePointer(op.path);
    if (tokens.length === 0) {
      doc = op.value;
      continue;
    }
    const parent = get(doc, tokens.slice(0, -1));
    const key = tokens[tokens.length - 1];
    if (parent === undefined) throw new Error(`path not found: ${op.path}`);
    switch (op.op) {
      case 'add':
        if (Array.isArray(parent)) parent.splice(key === '-' ? parent.length : Number(key), 0, op.value);
        else parent[key] = op.value;
        break;
      case 'remove':
        if (Array.isArray(parent)) parent.splice(Number(key), 1);
        else delete parent[key];
        break;
      case 'replace':
        if (Array.isArray(parent)) parent[Number(key)] = op.value;
        else parent[key] = op.value;
        break;
      default:
        throw new Error(`unsupported op ${op.op}`);
    }
  }
  return doc;
}

module.exports = { apply };
