#!/usr/bin/env node
'use strict';
// mdfmt [--check | --write] <file.md...>
//   (default)  print the formatted document(s) to stdout
//   --check    print the files whose tables are not formatted, exit 1 if there are any
//   --write    rewrite the files in place
const fs = require('node:fs');
const { formatTables } = require('./document');

function main(argv, out = process.stdout, err = process.stderr) {
  const check = argv.includes('--check');
  const write = argv.includes('--write');
  const files = argv.filter((a) => !a.startsWith('--'));
  if (!files.length || (check && write)) {
    err.write('usage: mdfmt [--check | --write] <file.md...>\n');
    return 2;
  }
  let unformatted = 0;
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f, 'utf8');
    } catch (e) {
      err.write(`${f}: ${e.message}\n`);
      return 2;
    }
    const formatted = formatTables(text);
    if (check) {
      if (formatted !== text) {
        out.write(`${f}\n`);
        unformatted++;
      }
    } else if (write) {
      if (formatted !== text) fs.writeFileSync(f, formatted);
    } else {
      out.write(formatted);
    }
  }
  return check && unformatted ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };
