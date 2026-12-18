'use strict';
const { displayWidth } = require('./width');

/** Wrap text to at most `width` columns per line, breaking at spaces. */
function wrap(text, width) {
  return text
    .split('\n')
    .map((line) => {
      const words = line.split(/\s+/).filter(Boolean);
      const out = [];
      let cur = '';
      for (const w of words) {
        if (cur && displayWidth(cur) + 1 + displayWidth(w) > width) {
          out.push(cur);
          cur = w;
        } else {
          cur = cur ? `${cur} ${w}` : w;
        }
      }
      out.push(cur);
      return out.join('\n');
    })
    .join('\n');
}

module.exports = { wrap };
