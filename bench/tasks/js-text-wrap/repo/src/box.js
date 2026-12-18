'use strict';
const { wrap } = require('./wrap');
const { displayWidth } = require('./width');

/** Text wrapped and drawn inside an ASCII box `width` columns wide. */
function box(text, width) {
  const inner = width - 4;
  const lines = wrap(text, inner).split('\n');
  const bar = `+${'-'.repeat(width - 2)}+`;
  return [bar, ...lines.map((l) => `| ${l}${' '.repeat(inner - displayWidth(l))} |`), bar].join('\n');
}

module.exports = { box };
