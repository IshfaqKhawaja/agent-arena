'use strict';
const { parseVersion, compare } = require('./version');
const { satisfies } = require('./range');

/** The highest of `versions` that satisfies `range`, or null. */
function maxSatisfying(versions, range) {
  let best = null;
  for (const text of versions) {
    if (!satisfies(text, range)) continue;
    if (best === null || compare(parseVersion(text), parseVersion(best)) > 0) best = text;
  }
  return best;
}

module.exports = { maxSatisfying };
