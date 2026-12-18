'use strict';
const { parseVersion, compare, PRE, BUILD } = require('./version');

const PART = '(\\*|[xX]|0|[1-9]\\d*)';
const PARTIAL_RE = new RegExp(`^v?${PART}(?:\\.${PART}(?:\\.${PART}(?:-(${PRE}))?(?:\\+(${BUILD}))?)?)?$`);
const ANY = { any: true };
const NONE = { none: true };

function invalid(range) {
  return new TypeError(`Invalid range: ${range}`);
}

const ver = (major, minor, patch, prerelease = []) => ({ major, minor, patch, prerelease, build: [] });
const cmp = (op, v) => ({ op, v });
const upper = (major, minor, patch) => cmp('<', ver(major, minor, patch, ['0']));

/** A partial version: null for a missing or wildcard part (and every part after it). */
function parsePartial(text, range) {
  const m = PARTIAL_RE.exec(text);
  if (!m) throw invalid(range);
  const wild = (s) => s === undefined || s === '*' || s === 'x' || s === 'X';
  let [major, minor, patch] = [m[1], m[2], m[3]].map((s) => (wild(s) ? null : Number(s)));
  if (major === null) minor = null;
  if (minor === null) patch = null;
  const prerelease = m[4] ? m[4].split('.') : [];
  if (patch === null && prerelease.length) throw invalid(range);
  return { major, minor, patch, prerelease };
}

function expand(op, p) {
  const { major: M, minor: m, patch: pa, prerelease } = p;
  const xM = M === null;
  const xm = m === null;
  const xp = pa === null;
  const full = () => ver(M, m, pa, prerelease);
  switch (op) {
    case '':
    case '=':
      if (xM) return [ANY];
      if (xm) return [cmp('>=', ver(M, 0, 0)), upper(M + 1, 0, 0)];
      if (xp) return [cmp('>=', ver(M, m, 0)), upper(M, m + 1, 0)];
      return [cmp('=', full())];
    case '~':
      if (xM) return [ANY];
      if (xm) return [cmp('>=', ver(M, 0, 0)), upper(M + 1, 0, 0)];
      return [cmp('>=', xp ? ver(M, m, 0) : full()), upper(M, m + 1, 0)];
    case '^':
      if (xM) return [ANY];
      if (xm) return [cmp('>=', ver(M, 0, 0)), upper(M + 1, 0, 0)];
      if (xp) return [cmp('>=', ver(M, m, 0)), M === 0 ? upper(0, m + 1, 0) : upper(M + 1, 0, 0)];
      if (M > 0) return [cmp('>=', full()), upper(M + 1, 0, 0)];
      if (m > 0) return [cmp('>=', full()), upper(0, m + 1, 0)];
      return [cmp('>=', full()), upper(0, 0, pa + 1)];
    case '>':
      if (xM) return [NONE];
      if (xm) return [cmp('>=', ver(M + 1, 0, 0))];
      if (xp) return [cmp('>=', ver(M, m + 1, 0))];
      return [cmp('>', full())];
    case '>=':
      if (xM) return [ANY];
      if (xm) return [cmp('>=', ver(M, 0, 0))];
      if (xp) return [cmp('>=', ver(M, m, 0))];
      return [cmp('>=', full())];
    case '<':
      if (xM) return [NONE];
      if (xm) return [upper(M, 0, 0)];
      if (xp) return [upper(M, m, 0)];
      return [cmp('<', full())];
    case '<=':
      if (xM) return [ANY];
      if (xm) return [upper(M + 1, 0, 0)];
      if (xp) return [upper(M, m + 1, 0)];
      return [cmp('<=', full())];
    default:
      throw new Error(`unknown operator ${op}`);
  }
}

function hyphen(lo, hi, range) {
  const a = parsePartial(lo, range);
  const b = parsePartial(hi, range);
  const out = [];
  if (a.major === null) out.push(ANY);
  else out.push(cmp('>=', ver(a.major, a.minor ?? 0, a.patch ?? 0, a.patch === null ? [] : a.prerelease)));
  if (b.major === null) out.push(ANY);
  else if (b.minor === null) out.push(upper(b.major + 1, 0, 0));
  else if (b.patch === null) out.push(upper(b.major, b.minor + 1, 0));
  else out.push(cmp('<=', ver(b.major, b.minor, b.patch, b.prerelease)));
  return out;
}

function parseSet(text, range) {
  const s = text.trim();
  if (s === '') return [ANY];
  const hy = /^(\S+)\s+-\s+(\S+)$/.exec(s);
  if (hy) return hyphen(hy[1], hy[2], range);
  const joined = s.replace(/(<=|>=|<|>|=|\^|~)\s+/g, '$1');
  return joined.split(/\s+/).flatMap((c) => {
    const m = /^(<=|>=|<|>|=|\^|~)?(.*)$/.exec(c);
    return expand(m[1] || '', parsePartial(m[2], range));
  });
}

function parseRange(range) {
  if (typeof range !== 'string') throw invalid(range);
  return range.split('||').map((set) => parseSet(set, range));
}

function test(v, c) {
  if (c.any) return true;
  if (c.none) return false;
  const r = compare(v, c.v);
  switch (c.op) {
    case '=':
      return r === 0;
    case '<':
      return r < 0;
    case '<=':
      return r <= 0;
    case '>':
      return r > 0;
    case '>=':
      return r >= 0;
    default:
      return false;
  }
}

function testSet(v, set) {
  if (!set.every((c) => test(v, c))) return false;
  if (!v.prerelease.length) return true;
  return set.some((c) => c.v && c.v.prerelease.length && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch);
}

/** Whether `version` is inside `range` ("^1.2.3", ">=1.0.0 <2.0.0 || 3.x", ...). */
function satisfies(version, range) {
  const sets = parseRange(range);
  const v = parseVersion(version);
  if (!v) return false;
  return sets.some((set) => testSet(v, set));
}

module.exports = { satisfies, parseRange, testSet };
