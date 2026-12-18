'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse, TomlError } = require('../src');

test('key/value pairs', () => {
  assert.deepStrictEqual(parse('name = "api"\nport = 8080\ndebug = false\nratio = 0.5\n'), { name: 'api', port: 8080, debug: false, ratio: 0.5 });
});

test('comments and blank lines', () => {
  assert.deepStrictEqual(parse('# settings\n\nhost = "localhost" # local only\n'), { host: 'localhost' });
});

test('tables', () => {
  assert.deepStrictEqual(parse('[server]\nhost = "x"\n\n[server.tls]\nenabled = true\n'), { server: { host: 'x', tls: { enabled: true } } });
});

test('arrays', () => {
  assert.deepStrictEqual(parse('ports = [80, 443]\nnames = ["a", "b"]\nnone = []\n'), { ports: [80, 443], names: ['a', 'b'], none: [] });
});

test('literal strings and escapes', () => {
  assert.deepStrictEqual(parse("path = 'C:\\temp'\nmsg = \"a\\tb\"\n"), { path: 'C:\\temp', msg: 'a\tb' });
});

test('an invalid value is a TomlError with its line', () => {
  assert.throws(() => parse('a = 1\nb = ?\n'), (e) => e instanceof TomlError && e.line === 2 && /line 2/.test(e.message));
});

test('stringify writes pairs and sections', () => {
  const { stringify } = require('../src');
  assert.strictEqual(stringify({ name: 'api', port: 8080, server: { host: 'x' } }), 'name = "api"\nport = 8080\n\n[server]\nhost = "x"\n');
});
