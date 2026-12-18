'use strict';
const { parsePointer, formatPointer, get, has, isContainer, arrayIndex } = require('./pointer');

const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function setMember(obj, key, value) {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (!isContainer(a) || !isContainer(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => has(b, k) && deepEqual(a[k], b[k]));
}

/** Applies operations to a working copy, recording how to undo each change. */
class Patcher {
  constructor(doc) {
    this.doc = doc;
    this.undo = [];
  }

  parent(tokens, path) {
    const parent = get(this.doc, tokens.slice(0, -1));
    if (!isContainer(parent)) throw new Error(`path "${path}" has no parent container`);
    return parent;
  }

  /** The existing value at a pointer; throws when there is none. */
  value(path) {
    const tokens = parsePointer(path);
    const v = get(this.doc, tokens);
    if (v === undefined) throw new Error(`path "${path}" does not exist`);
    return v;
  }

  add(path, value) {
    const tokens = parsePointer(path);
    if (!tokens.length) {
      this.undo.push({ op: 'replace', path: '', value: clone(this.doc) });
      this.doc = value;
      return;
    }
    const parent = this.parent(tokens, path);
    const key = tokens[tokens.length - 1];
    if (Array.isArray(parent)) {
      const i = key === '-' ? parent.length : arrayIndex(key);
      if (i < 0 || i > parent.length) throw new Error(`index "${key}" is out of range in "${path}"`);
      parent.splice(i, 0, value);
      this.undo.push({ op: 'remove', path: formatPointer([...tokens.slice(0, -1), i]) });
    } else {
      if (has(parent, key)) this.undo.push({ op: 'replace', path, value: clone(parent[key]) });
      else this.undo.push({ op: 'remove', path });
      setMember(parent, key, value);
    }
  }

  remove(path) {
    const tokens = parsePointer(path);
    if (!tokens.length) throw new Error('cannot remove the whole document');
    const old = this.value(path);
    const parent = this.parent(tokens, path);
    const key = tokens[tokens.length - 1];
    if (Array.isArray(parent)) parent.splice(arrayIndex(key), 1);
    else delete parent[key];
    this.undo.push({ op: 'add', path, value: clone(old) });
    return old;
  }

  replace(path, value) {
    const old = this.value(path);
    const tokens = parsePointer(path);
    if (!tokens.length) this.doc = value;
    else {
      const parent = this.parent(tokens, path);
      const key = tokens[tokens.length - 1];
      if (Array.isArray(parent)) parent[arrayIndex(key)] = value;
      else setMember(parent, key, value);
    }
    this.undo.push({ op: 'replace', path, value: clone(old) });
  }

  move(from, path) {
    const f = parsePointer(from);
    const p = parsePointer(path);
    this.value(from);
    if (from === path) return;
    if (f.length < p.length && f.every((t, i) => t === p[i])) throw new Error(`cannot move "${from}" into its own child "${path}"`);
    const v = this.remove(from);
    this.add(path, v);
  }

  copy(from, path) {
    this.add(path, clone(this.value(from)));
  }

  test(path, value) {
    if (!deepEqual(this.value(path), value)) throw new Error(`test failed at "${path}"`);
  }
}

const NEEDS = { add: ['path', 'value'], remove: ['path'], replace: ['path', 'value'], move: ['from', 'path'], copy: ['from', 'path'], test: ['path', 'value'] };

function run(document, patch) {
  if (!Array.isArray(patch)) throw new TypeError('a patch must be an array of operations');
  const p = new Patcher(clone(document));
  patch.forEach((op, index) => {
    try {
      if (!isContainer(op) || Array.isArray(op)) throw new Error('an operation must be an object');
      const needs = NEEDS[op.op];
      if (!needs) throw new Error(`unknown op "${op.op}"`);
      for (const k of needs) if (!has(op, k)) throw new Error(`"${op.op}" needs "${k}"`);
      for (const k of ['path', 'from']) if (needs.includes(k) && typeof op[k] !== 'string') throw new Error(`"${k}" must be a string`);
      switch (op.op) {
        case 'add':
          return p.add(op.path, clone(op.value));
        case 'remove':
          return void p.remove(op.path);
        case 'replace':
          return p.replace(op.path, clone(op.value));
        case 'move':
          return p.move(op.from, op.path);
        case 'copy':
          return p.copy(op.from, op.path);
        case 'test':
          return p.test(op.path, op.value);
      }
    } catch (e) {
      const err = new Error(`operation ${index} (${op && op.op}) failed: ${e.message}`);
      err.index = index;
      throw err;
    }
  });
  return { document: p.doc, inverse: p.undo.reverse() };
}

/** Apply an RFC 6902 JSON Patch to a document and return the result. */
function apply(document, patch) {
  return run(document, patch).document;
}

/** Apply a patch and also return a patch that undoes it. */
function applyWithInverse(document, patch) {
  return run(document, patch);
}

module.exports = { apply, applyWithInverse };
