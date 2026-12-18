'use strict';

/** Parse CSV text into an array of records, each an array of field strings. */
function parse(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const fields = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        quoted = !quoted;
      } else if (ch === ',' && !quoted) {
        fields.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur) fields.push(cur.trim());
    if (fields.length) rows.push(fields);
  }
  return rows;
}

module.exports = { parse };
