'use strict';

/** The cells of a table row, trimmed. */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isDelimiterRow(line) {
  return /^[\s|:-]+$/.test(line) && line.includes('-');
}

module.exports = { splitRow, isDelimiterRow };
