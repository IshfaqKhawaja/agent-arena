'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { next } = require('../src/cron');

const at = (s) => new Date(s);
const iso = (d) => d && d.toISOString();

test('a fixed time each day', () => {
  assert.strictEqual(iso(next('30 9 * * *', at('2025-03-10T08:00:00Z'))), '2025-03-10T09:30:00.000Z');
  assert.strictEqual(iso(next('30 9 * * *', at('2025-03-10T10:00:00Z'))), '2025-03-11T09:30:00.000Z');
});

test('first of the month at midnight', () => {
  assert.strictEqual(iso(next('0 0 1 * *', at('2025-01-15T12:00:00Z'))), '2025-02-01T00:00:00.000Z');
});

test('a list of hours', () => {
  assert.strictEqual(iso(next('0 6,18 * * *', at('2025-05-01T07:00:00Z'))), '2025-05-01T18:00:00.000Z');
});
