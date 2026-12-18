'use strict';

/** Parse CSV text (RFC 4180) into an array of records, each an array of field strings. */
function parse(text) {
  const rows = [];
  let row = [];
  let field = '';
  let i = 0;
  let line = 1;
  let atFieldStart = true;
  const endField = () => { row.push(field); field = ''; atFieldStart = true; };
  const endRow = () => { endField(); rows.push(row); row = []; };
  if (text === '') return rows;
  while (i < text.length) {
    const ch = text[i];
    if (atFieldStart && ch === '"') {
      const startLine = line;
      i++;
      for (;;) {
        if (i >= text.length) throw new Error(`unterminated quote at line ${startLine}`);
        const c = text[i];
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          i++;
          break;
        }
        if (c === '\n') line++;
        field += c;
        i++;
      }
      atFieldStart = false;
      continue;
    }
    atFieldStart = false;
    if (ch === ',') { endField(); i++; continue; }
    if (ch === '\r' && text[i + 1] === '\n') { endRow(); line++; i += 2; continue; }
    if (ch === '\n') { endRow(); line++; i++; continue; }
    field += ch;
    i++;
  }
  // A line break at the very end does not start another record.
  const endedWithBreak = text.endsWith('\n') && row.length === 0 && field === '' && atFieldStart;
  if (!endedWithBreak) endRow();
  return rows;
}

module.exports = { parse };
