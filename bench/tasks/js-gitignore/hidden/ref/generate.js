'use strict';
// Seeded generator of .gitignore trees and paths, used by the randomised hidden test.

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['a', 'b', 'ab', 'abc', 'x.log', 'y.log', '.env', 'A', 'Ab', 'B.txt', 'build', 'Build', 'n1', 'n7', 'a b', 'ab ', '#c', '!d', 'e[1]', 'f*', 'q?', 'b\\x', 'z-', 'keep', 'k.c', 'k.h', 'é', 'café', 'Été', '日本', 'ü.log'];
const COMMON = ['a', 'b', 'ab', 'x.log', 'build', 'n1', 'keep', 'k.c', 'A', '.env'];
const DIRS = ['a', 'build', 'a/b', 'A', 'ab', 'b/keep', 'a/a', 'é', 'Build'];
const GLOBS = ['*', '*', 'a*', '*.log', '*.c', '?', 'a?', '??', '[ab]', '[!a]*', '[^b]', '[a-c]*', '[A-Z]*', '[A-a]', 'n[0-9]', '*b', 'b*', '**', '\\*', 'b\\\\x', 'e\\[1]', '[]a]*', '[a-]', '[c-a]', 'a**', '**b', '*.[ch]', 'k.[!c]', '[[:alpha:]]', 'f\\*', 'q\\?', 'a\\ b', '[a-c-e]', 'a[', '[!]', 'caf?', 'caf??', '[é]', '[é][é]', '*é', '[a-é]?', '日?*', '[!a][!a]', '???', '[à-ÿ]*', 'é*', 'Été', 'ab**', 'b**', 'n**.log', 'k.**'];

function generator(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const chance = (p) => r() < p;

  const escapeName = (name) => {
    let out = '';
    for (let i = 0; i < name.length; i++) {
      const c = name[i];
      if ('*?[\\'.includes(c)) out += '\\' + c;
      else if (i === 0 && (c === '#' || c === '!')) out += '\\' + c;
      else if (c === ' ' && i === name.length - 1) out += '\\ ';
      else out += c;
    }
    return out;
  };
  const segment = () => {
    const k = r();
    if (k < 0.35) return escapeName(pick(chance(0.6) ? COMMON : NAMES));
    if (k < 0.45) return pick(chance(0.6) ? COMMON : NAMES);
    return pick(GLOBS);
  };
  const pattern = () => {
    const n = 1 + Math.floor(r() * (chance(0.5) ? 1 : 3));
    const segs = Array.from({ length: n }, segment);
    const k = r();
    if (k < 0.12) segs.unshift('**');
    else if (k < 0.2) segs.push('**');
    else if (k < 0.27 && segs.length >= 1) segs.splice(1, 0, '**');
    let p = segs.join('/');
    if (chance(0.2)) p = '/' + p;
    if (chance(0.25)) p += '/';
    if (chance(0.25)) p = '!' + p;
    return p;
  };
  const line = () => {
    const k = r();
    let s;
    if (k < 0.08) s = '#' + pattern();
    else if (k < 0.14) s = pick(['', ' ', '   ', '\t', '!', '/', '!/', '\\#', '\\!b']);
    else s = pattern();
    const t = r();
    if (t < 0.08) s += pick([' ', '  ', '\\ ', '\\  ', '\\\\ ', '\t', ' \\']);
    if (chance(0.1)) s += '\r';
    return s;
  };
  const file = (min, max) => {
    const n = min + Math.floor(r() * (max - min + 1));
    return Array.from({ length: n }, line).join('\n') + (chance(0.8) ? '\n' : '');
  };
  const tree = () => {
    const files = { '': file(1, 7) };
    const extra = Math.floor(r() * 3);
    for (let i = 0; i < extra; i++) files[pick(DIRS)] = file(1, 4);
    return files;
  };
  const path = () => {
    const depth = 1 + Math.floor(r() * (chance(0.5) ? 2 : 4));
    const segs = [];
    for (let i = 0; i < depth; i++) {
      if (i === 0 && chance(0.4)) segs.push(...pick(DIRS).split('/'));
      else segs.push(pick(chance(0.6) ? COMMON : NAMES));
    }
    return segs.join('/');
  };
  const NODE_NAMES = ['a', 'b', 'A', 'build', 'keep', 'x.log', 'k.c', 'é', 'café', '.env', 'n1', 'Build', 'ab'];
  /** A nested tree for walk: files are strings, directories objects, with some .gitignore files. */
  const walkTree = (depth = 0) => {
    const t = {};
    if (chance(depth === 0 ? 0.9 : 0.35)) {
      const simple = () => (chance(0.3) ? '!' : '') + (chance(0.2) ? '/' : '') + pick(NODE_NAMES.concat(['*.log', '*.c', '[a-c]*', 'É', 'B*', '.gitignore'])) + (chance(0.3) ? '/' : '');
      const extra = Array.from({ length: 1 + Math.floor(r() * 4) }, simple).join('\n');
      t['.gitignore'] = file(0, depth === 0 ? 4 : 2) + extra;
    }
    const n = Math.floor(r() * (depth === 0 ? 7 : 4));
    for (let i = 0; i < n; i++) {
      const name = pick(NODE_NAMES);
      if (name in t) continue;
      t[name] = depth < 3 && chance(0.45) ? walkTree(depth + 1) : '';
    }
    if (chance(0.03)) t['.gitignore'] = {};
    if (chance(0.08)) t['.git'] = chance(0.8) ? { '.gitignore': '!*\n*\n', HEAD: '', refs: { main: '' } } : 'gitdir: x';
    return t;
  };
  return { tree, path, walkTree, chance, pick };
}

module.exports = { generator };
