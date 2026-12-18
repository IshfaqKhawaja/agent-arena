'use strict';
const { parseVersion, compare } = require('./version');
const { satisfies, parseRange, testSet } = require('./range');

/** The highest of `versions` that satisfies `range`, or null. */
function maxSatisfying(versions, range) {
  let best = null;
  for (const text of versions) {
    if (!satisfies(text, range)) continue;
    if (best === null || compare(parseVersion(text), parseVersion(best)) > 0) best = text;
  }
  return best;
}

const ver = (major, minor, patch, prerelease = []) => ({ major, minor, patch, prerelease, build: [] });
const sameTuple = (a, b) => a.major === b.major && a.minor === b.minor && a.patch === b.patch;
const format = (v) => `${v.major}.${v.minor}.${v.patch}${v.prerelease.length ? `-${v.prerelease.join('.')}` : ''}`;

/** The lowest version that satisfies `range`, as a string, or null if none does. */
function minVersion(range) {
  let best = null;
  for (const set of parseRange(range)) {
    if (set.some((c) => c.none)) continue;
    const comps = set.filter((c) => c.v);
    const candidates = [];
    // The lowest release: the highest lower bound, as a release.
    let low = ver(0, 0, 0);
    for (const { op, v } of comps) {
      let b = null;
      if (op === '>=' || op === '=') b = ver(v.major, v.minor, v.patch);
      else if (op === '>') b = v.prerelease.length ? ver(v.major, v.minor, v.patch) : ver(v.major, v.minor, v.patch + 1);
      if (b && compare(b, low) > 0) low = b;
    }
    candidates.push(low);
    // The lowest prerelease of each tuple that a prerelease comparator in the set names.
    for (const t of comps) {
      if (!t.v.prerelease.length) continue;
      let p = ver(t.v.major, t.v.minor, t.v.patch, ['0']);
      for (const { op, v } of comps) {
        if (!v.prerelease.length || !sameTuple(v, t.v)) continue;
        let b = null;
        if (op === '>=' || op === '=') b = v;
        else if (op === '>') b = ver(v.major, v.minor, v.patch, [...v.prerelease, '0']);
        if (b && compare(b, p) > 0) p = b;
      }
      candidates.push(p);
    }
    for (const c of candidates) if (testSet(c, set) && (best === null || compare(c, best) < 0)) best = c;
  }
  return best && format(best);
}

module.exports = { maxSatisfying, minVersion };
