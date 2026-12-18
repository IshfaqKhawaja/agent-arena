'use strict';
const { displayWidth } = require('./width');

function pad(text, width) {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

/**
 * Format a table given its header cells and body rows (arrays of cell strings). Returns the lines:
 * header, delimiter, then one line per body row.
 */
function formatTable(header, body) {
  const rows = [header, ...body];
  const widths = header.map((_, i) => Math.max(3, ...rows.map((r) => displayWidth(r[i] ?? ''))));
  const line = (cells) => '| ' + cells.join(' | ') + ' |';
  const out = [line(header.map((c, i) => pad(c, widths[i])))];
  out.push(line(widths.map((w) => '-'.repeat(w))));
  for (const r of body) out.push(line(r.map((c, i) => pad(c, widths[i] ?? 3))));
  return out;
}

module.exports = { formatTable, pad };
