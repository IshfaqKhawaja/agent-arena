#!/usr/bin/env node
'use strict';
// rfilter '<expression>' [file.json]: prints the records of a JSON array (from the file or stdin)
// that match the expression, as a JSON array.
// rfilter --explain '<expression>': prints the expression in its standard form.
const fs = require('node:fs');
const { filter, format, FilterSyntaxError } = require('./index');

function main(argv, stdin, stdout, stderr) {
  if (argv[0] === '--explain') {
    try {
      stdout.write(format(argv[1] ?? '') + '\n');
      return 0;
    } catch (e) {
      if (e instanceof FilterSyntaxError) {
        stderr.write(`${e.message}\n`);
        return 1;
      }
      throw e;
    }
  }
  const [expr, file] = argv;
  if (!expr) {
    stderr.write('usage: rfilter <expression> [file.json]\n');
    return 2;
  }
  let records;
  try {
    records = JSON.parse(file ? fs.readFileSync(file, 'utf8') : stdin());
  } catch (e) {
    stderr.write(`cannot read records: ${e.message}\n`);
    return 2;
  }
  if (!Array.isArray(records)) {
    stderr.write('the input must be a JSON array\n');
    return 2;
  }
  try {
    stdout.write(JSON.stringify(filter(records, expr), null, 2) + '\n');
    return 0;
  } catch (e) {
    if (e instanceof FilterSyntaxError) {
      stderr.write(`${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), () => fs.readFileSync(0, 'utf8'), process.stdout, process.stderr);
}

module.exports = { main };
