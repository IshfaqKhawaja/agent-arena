'use strict';
const { next } = require('./cron');

/** The next `count` run times of a job after `from`. */
function upcoming(expression, from, count) {
  const out = [];
  let t = from;
  while (out.length < count) {
    t = next(expression, t);
    if (!t) break;
    out.push(t);
  }
  return out;
}

module.exports = { upcoming };
