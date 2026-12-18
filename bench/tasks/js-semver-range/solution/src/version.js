'use strict';

const NUM = '0|[1-9]\\d*';
const PRE_ID = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = '[0-9A-Za-z-]+';
const PRE = `${PRE_ID}(?:\\.${PRE_ID})*`;
const BUILD = `${BUILD_ID}(?:\\.${BUILD_ID})*`;
const VERSION_RE = new RegExp(`^v?(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${PRE}))?(?:\\+(${BUILD}))?$`);

/** Parse "1.2.3", "1.2.3-beta.1" or "1.2.3+build" into its parts, or null when it is not a version. */
function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const m = VERSION_RE.exec(text.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

const isNum = (s) => /^\d+$/.test(s);

function compareIdentifiers(a, b) {
  const an = isNum(a);
  const bn = isNum(b);
  if (an && bn) {
    const x = Number(a);
    const y = Number(b);
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (an) return -1;
  if (bn) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** -1, 0 or 1: the precedence of version a against version b (both parsed). */
function compare(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (!ap.length && !bp.length) return 0;
  if (!ap.length) return 1;
  if (!bp.length) return -1;
  const n = Math.max(ap.length, bp.length);
  for (let i = 0; i < n; i++) {
    if (ap[i] === undefined) return -1;
    if (bp[i] === undefined) return 1;
    const c = compareIdentifiers(ap[i], bp[i]);
    if (c) return c;
  }
  return 0;
}

module.exports = { parseVersion, compare, PRE, BUILD };
