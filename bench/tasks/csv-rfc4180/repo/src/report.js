'use strict';
const { parse } = require('./csv');

/** Total of one numeric column, by header name. */
function columnTotal(text, column) {
  const [header, ...rows] = parse(text);
  const i = header.indexOf(column);
  if (i < 0) throw new Error(`no column ${column}`);
  return rows.reduce((sum, r) => sum + Number(r[i] || 0), 0);
}

module.exports = { columnTotal };
