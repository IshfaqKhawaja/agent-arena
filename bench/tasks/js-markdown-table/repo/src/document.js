'use strict';
const { splitRow, isDelimiterRow } = require('./cells');
const { formatTable } = require('./table');

const isTableLine = (line) => line.trim().startsWith('|');

/** Reformat every table in a Markdown document; everything else is left as it was. */
function formatTables(doc) {
  const lines = doc.split('\n').map((l) => l.trimEnd());
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (isTableLine(lines[i]) && i + 1 < lines.length && isDelimiterRow(lines[i + 1])) {
      const header = splitRow(lines[i]);
      const body = [];
      let j = i + 2;
      while (j < lines.length && isTableLine(lines[j])) {
        body.push(splitRow(lines[j]));
        j++;
      }
      out.push(...formatTable(header, body));
      i = j;
      continue;
    }
    out.push(lines[i]);
    i++;
  }
  return out.join('\n');
}

module.exports = { formatTables };
