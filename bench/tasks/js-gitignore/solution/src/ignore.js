'use strict';

// .gitignore matching: lines are read into patterns (rules 4-12), patterns are compiled into glob
// tokens (rules 13-23) and paths are decided from the root down (rules 24-29).

function isValidPath(p) {
  if (typeof p !== 'string' || p === '') return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** Rule 6: trailing spaces go, except those escaped by a backslash pair. */
function trimTrailingSpaces(line) {
  let lastSpace = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === ' ') {
      if (lastSpace < 0) lastSpace = i;
    } else if (c === '\\') {
      i++;
      if (i >= line.length) return line;
      lastSpace = -1;
    } else lastSpace = -1;
  }
  return lastSpace >= 0 ? line.slice(0, lastSpace) : line;
}

// Patterns and paths are matched as UTF-8 bytes (rule 13).
const SLASH = 0x2f;
const STAR = 0x2a;
const QMARK = 0x3f;
const BACKSLASH = 0x5c;
const LBRACKET = 0x5b;
const RBRACKET = 0x5d;
const BANG = 0x21;
const CARET = 0x5e;
const DASH = 0x2d;

/** Glob tokens for a pattern, or null when the pattern matches nothing (rules 16, 19). */
function compileGlob(pattern, anchored) {
  const s = Buffer.from(pattern, 'utf8');
  const toks = [];
  let i = 0;
  const n = s.length;
  // Rule 20: in an anchored pattern, a run of '*' right after the literal prefix counts as at the start.
  let prefix = 0;
  if (anchored) while (prefix < n && ![STAR, QMARK, LBRACKET, BACKSLASH].includes(s[prefix])) prefix++;
  while (i < n) {
    const c = s[i];
    if (c === BACKSLASH) {
      if (i + 1 >= n) return null;
      toks.push({ t: 'lit', c: s[i + 1] });
      i += 2;
    } else if (c === QMARK) {
      toks.push({ t: 'any' });
      i++;
    } else if (c === STAR) {
      let j = i;
      while (j < n && s[j] === STAR) j++;
      const startOk = i === 0 || i === prefix || s[i - 1] === SLASH;
      const endOk = j === n || s[j] === SLASH;
      if (j - i >= 2 && startOk && endOk) {
        if (j === n) toks.push({ t: 'rest' });
        else {
          toks.push({ t: 'dirs' });
          j++; // the '/' after it belongs to it
        }
      } else toks.push({ t: 'star' });
      i = j;
    } else if (c === LBRACKET) {
      let k = i + 1;
      let negated = false;
      if (k < n && (s[k] === BANG || s[k] === CARET)) {
        negated = true;
        k++;
      }
      const items = [];
      let first = true;
      let closed = false;
      while (k < n) {
        if (s[k] === RBRACKET && !first) {
          closed = true;
          k++;
          break;
        }
        first = false;
        let lo;
        if (s[k] === BACKSLASH) {
          if (k + 1 >= n) return null;
          lo = s[k + 1];
          k += 2;
        } else lo = s[k++];
        if (k + 1 < n && s[k] === DASH && s[k + 1] !== RBRACKET) {
          k++;
          let hi;
          if (s[k] === BACKSLASH) {
            if (k + 1 >= n) return null;
            hi = s[k + 1];
            k += 2;
          } else hi = s[k++];
          items.push([lo, hi]);
        } else items.push([lo, lo]);
      }
      if (!closed) return null;
      toks.push({ t: 'class', negated, items });
      i = k;
    } else {
      toks.push({ t: 'lit', c });
      i++;
    }
  }
  return toks;
}

const isUpper = (b) => b >= 0x41 && b <= 0x5a;
const isLower = (b) => b >= 0x61 && b <= 0x7a;
const otherCase = (b) => (isUpper(b) ? b + 32 : isLower(b) ? b - 32 : b);
/** ASCII-only lower-casing, for comparing directory keys with ignoreCase. */
const foldAscii = (str) => str.replace(/[A-Z]/g, (c) => c.toLowerCase());

function sameByte(a, b, icase) {
  return a === b || (icase && otherCase(a) === b);
}

function inClass(tok, b, icase) {
  if (b === SLASH) return false;
  const alt = icase ? otherCase(b) : b;
  let hit = false;
  for (const [lo, hi] of tok.items) {
    if ((lo <= b && b <= hi) || (lo <= alt && alt <= hi)) {
      hit = true;
      break;
    }
  }
  return hit !== tok.negated;
}

function globMatch(toks, str, icase) {
  const text = Buffer.from(str, 'utf8');
  const memo = new Map();
  const rec = (ti, pos) => {
    if (ti === toks.length) return pos === text.length;
    const key = ti * 65536 + pos;
    if (memo.has(key)) return memo.get(key);
    const tk = toks[ti];
    let r = false;
    switch (tk.t) {
      case 'lit':
        r = pos < text.length && sameByte(text[pos], tk.c, icase) && rec(ti + 1, pos + 1);
        break;
      case 'any':
        r = pos < text.length && text[pos] !== SLASH && rec(ti + 1, pos + 1);
        break;
      case 'class':
        r = pos < text.length && inClass(tk, text[pos], icase) && rec(ti + 1, pos + 1);
        break;
      case 'star':
        for (let p = pos; ; p++) {
          if (rec(ti + 1, p)) {
            r = true;
            break;
          }
          if (p >= text.length || text[p] === SLASH) break;
        }
        break;
      case 'rest':
        r = true;
        break;
      case 'dirs':
        if (rec(ti + 1, pos)) r = true;
        else {
          for (let p = pos; p < text.length; p++) {
            if (text[p] === SLASH && rec(ti + 1, p + 1)) {
              r = true;
              break;
            }
          }
        }
        break;
      default:
        throw new Error(`unknown token ${tk.t}`);
    }
    memo.set(key, r);
    return r;
  };
  return rec(0, 0);
}

/** One line of a .gitignore: null for comments and blank lines. */
function parseLine(raw, base, line) {
  const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  if (text.startsWith('#')) return null;
  let s = trimTrailingSpaces(text);
  if (s === '') return null;
  let negated = false;
  if (s[0] === '!') {
    negated = true;
    s = s.slice(1);
  }
  let dirOnly = false;
  if (s.endsWith('/')) {
    dirOnly = true;
    s = s.slice(0, -1);
  }
  const anchored = s.includes('/');
  if (anchored && s[0] === '/') s = s.slice(1);
  const tokens = s === '' ? null : compileGlob(s, anchored);
  return { base, line, text, negated, dirOnly, anchored, tokens };
}

function parseFile(content, base) {
  const out = [];
  content.split('\n').forEach((raw, i) => {
    const p = parseLine(raw, base, i + 1);
    if (p) out.push(p);
  });
  return out;
}

function createMatcher(files, options = {}) {
  if (files === null || typeof files !== 'object' || Array.isArray(files)) throw new TypeError('files must be an object');
  if (options === null || typeof options !== 'object') throw new TypeError('options must be an object');
  const icase = options.ignoreCase === true;
  const dirKey = (d) => (icase ? foldAscii(d) : d);
  const byDir = new Map();
  for (const key of Object.keys(files)) {
    if (key !== '' && !isValidPath(key)) throw new TypeError(`not a directory path: ${JSON.stringify(key)}`);
    if (typeof files[key] !== 'string') throw new TypeError(`the .gitignore of ${JSON.stringify(key)} is not a string`);
    if (byDir.has(dirKey(key))) throw new TypeError(`two keys for the same directory: ${JSON.stringify(key)}`);
    byDir.set(dirKey(key), parseFile(files[key], key));
  }

  const matches = (pat, rel, name, isDir) => {
    if (!pat.tokens) return false;
    if (pat.dirOnly && !isDir) return false;
    return globMatch(pat.tokens, pat.anchored ? rel : name, icase);
  };

  // Rule 26: the last pattern matching `path` among the files of its proper ancestors.
  const lastMatch = (segs, isDir) => {
    let found = null;
    const name = segs[segs.length - 1];
    for (let k = 0; k < segs.length; k++) {
      const pats = byDir.get(dirKey(segs.slice(0, k).join('/')));
      if (!pats) continue;
      const rel = segs.slice(k).join('/');
      for (const pat of pats) if (matches(pat, rel, name, isDir)) found = pat;
    }
    return found;
  };

  const describe = (ignored, pat) =>
    pat ? { ignored, file: pat.base, line: pat.line, pattern: pat.text } : { ignored, file: null, line: null, pattern: null };

  const check = (path, isDir) => {
    if (!isValidPath(path)) throw new TypeError(`not a valid path: ${JSON.stringify(path)}`);
    if (typeof isDir !== 'boolean') throw new TypeError('isDir must be a boolean');
    const segs = path.split('/');
    for (let k = 1; k < segs.length; k++) {
      const pat = lastMatch(segs.slice(0, k), true);
      if (pat && !pat.negated) return describe(true, pat);
    }
    const pat = lastMatch(segs, isDir);
    return describe(pat ? !pat.negated : false, pat);
  };

  return {
    check,
    isIgnored: (path, isDir) => check(path, isDir).ignored,
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isValidName = (n) => n !== '' && n !== '.' && n !== '..' && !n.includes('/');

/** Rules 30-34: the files of a tree, kept or ignored, reading its .gitignore files. */
function walk(tree, options = {}) {
  if (!isPlainObject(tree)) throw new TypeError('tree must be an object');
  const files = {};
  const collect = (dir, prefix) => {
    for (const name of Object.keys(dir)) {
      if (!isValidName(name)) throw new TypeError(`not a valid name: ${JSON.stringify(name)}`);
      const v = dir[name];
      if (typeof v === 'string') {
        if (name === '.gitignore' && prefix !== null) files[prefix] = v;
      } else if (isPlainObject(v)) {
        if (name !== '.git' && prefix !== null) collect(v, prefix ? `${prefix}/${name}` : name);
        else collect(v, null); // checked, never read (rule 34)
      } else throw new TypeError(`not a file or directory: ${JSON.stringify(name)}`);
    }
  };
  collect(tree, '');
  const m = createMatcher(files, options);
  const hasFile = (dir) => Object.values(dir).some((v) => typeof v === 'string' || hasFile(v));
  const kept = [];
  const ignored = [];
  const visit = (dir, prefix) => {
    for (const name of Object.keys(dir)) {
      const v = dir[name];
      const p = prefix ? `${prefix}/${name}` : name;
      if (typeof v === 'string') (m.isIgnored(p, false) ? ignored : kept).push(p);
      else if (name === '.git') continue;
      else if (m.isIgnored(p, true)) {
        if (hasFile(v)) ignored.push(`${p}/`);
      } else visit(v, p);
    }
  };
  visit(tree, '');
  return { kept: kept.sort(), ignored: ignored.sort() };
}

module.exports = { createMatcher, walk };
