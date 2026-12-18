'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { next } = require('../src/cron');

const at = (s) => new Date(s);
const iso = (d) => (d ? d.toISOString() : d);
const n = (expr, after, tz) => iso(next(expr, at(after), tz ? { tz } : undefined));

test('strictly after: a matching afterDate is skipped', () => {
  assert.strictEqual(n('30 9 * * *', '2025-03-10T09:30:00.000Z'), '2025-03-11T09:30:00.000Z');
  assert.strictEqual(n('* * * * *', '2025-03-10T09:30:00.000Z'), '2025-03-10T09:31:00.000Z');
});

test('seconds and milliseconds of afterDate are dropped from the result', () => {
  assert.strictEqual(n('* * * * *', '2025-03-10T09:30:45.123Z'), '2025-03-10T09:31:00.000Z');
  assert.strictEqual(n('30 9 * * *', '2025-03-10T09:29:59.999Z'), '2025-03-10T09:30:00.000Z');
});

test('afterDate is not modified and a new Date is returned', () => {
  const after = at('2025-03-10T09:29:10.000Z');
  const r = next('30 9 * * *', after);
  assert.strictEqual(after.toISOString(), '2025-03-10T09:29:10.000Z');
  assert.notStrictEqual(r, after);
});

test('*/15 in minutes', () => {
  assert.strictEqual(n('*/15 * * * *', '2025-01-01T10:16:00Z'), '2025-01-01T10:30:00.000Z');
  assert.strictEqual(n('*/15 * * * *', '2025-01-01T10:45:00Z'), '2025-01-01T11:00:00.000Z');
});

test('stepped range 10-50/20', () => {
  assert.strictEqual(n('10-50/20 * * * *', '2025-01-01T10:11:00Z'), '2025-01-01T10:30:00.000Z');
  assert.strictEqual(n('10-50/20 * * * *', '2025-01-01T10:50:00Z'), '2025-01-01T11:10:00.000Z');
});

test('a/n runs from a to the end of the field', () => {
  assert.strictEqual(n('0 0 5/10 * *', '2025-01-06T00:00:00Z'), '2025-01-15T00:00:00.000Z');
  assert.strictEqual(n('0 0 5/10 * *', '2025-01-25T00:00:00Z'), '2025-02-05T00:00:00.000Z');
});

test('lists mixing values, ranges and steps', () => {
  assert.strictEqual(n('0 1,5-7,20-23/2 * * *', '2025-01-01T07:00:00Z'), '2025-01-01T20:00:00.000Z');
  assert.strictEqual(n('0 1,5-7,20-23/2 * * *', '2025-01-01T20:00:00Z'), '2025-01-01T22:00:00.000Z');
});

test('month names, case-insensitive, and month steps', () => {
  assert.strictEqual(n('0 0 1 jan,Jul *', '2025-02-01T00:00:00Z'), '2025-07-01T00:00:00.000Z');
  assert.strictEqual(n('0 0 1 */3 *', '2025-02-01T00:00:00Z'), '2025-04-01T00:00:00.000Z');
  assert.strictEqual(n('0 0 1 MAR-MAY *', '2025-05-01T00:00:00Z'), '2026-03-01T00:00:00.000Z');
});

test('weekday names and ranges (2025-01-01 is a Wednesday)', () => {
  assert.strictEqual(n('0 9 * * MON-FRI', '2025-01-03T10:00:00Z'), '2025-01-06T09:00:00.000Z');
  assert.strictEqual(n('0 9 * * mon-fri/2', '2025-01-01T10:00:00Z'), '2025-01-03T09:00:00.000Z');
});

test('weekday 7 is Sunday, alone and as a range end', () => {
  assert.strictEqual(n('0 0 * * 7', '2025-01-01T00:00:00Z'), '2025-01-05T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * 0', '2025-01-01T00:00:00Z'), '2025-01-05T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * 6-7', '2025-01-05T00:00:00Z'), '2025-01-11T00:00:00.000Z');
});

test('day-of-week a/n runs to 7 (Sunday)', () => {
  // 1/3 is 1,4,7: Monday, Thursday, Sunday. 2025-01-02 is a Thursday.
  assert.strictEqual(n('0 0 * * 1/3', '2025-01-02T00:00:00Z'), '2025-01-05T00:00:00.000Z');
});

test('both day fields restricted: either may match', () => {
  // the 13th, or any Friday. 2025-01-03 is a Friday.
  assert.strictEqual(n('0 0 13 * FRI', '2025-01-01T00:00:00Z'), '2025-01-03T00:00:00.000Z');
  assert.strictEqual(n('0 0 13 * FRI', '2025-01-10T00:00:00Z'), '2025-01-13T00:00:00.000Z');
});

test('only one day field restricted: just that one counts', () => {
  assert.strictEqual(n('0 0 13 * *', '2025-01-01T00:00:00Z'), '2025-01-13T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * FRI', '2025-01-04T00:00:00Z'), '2025-01-10T00:00:00.000Z');
});

test('a day field starting with * counts as unrestricted, so both must match', () => {
  // odd days of the month that are also Mondays: 2025-01-13 is the first.
  assert.strictEqual(n('0 0 */2 * MON', '2025-01-01T00:00:00Z'), '2025-01-13T00:00:00.000Z');
  // */7 on day-of-week is Sunday only (0 and 7): the 13th that is also a Sunday is 2025-04-13.
  assert.strictEqual(n('0 0 13 * */7', '2025-01-01T00:00:00Z'), '2025-04-13T00:00:00.000Z');
});

test('day 31 skips months without one', () => {
  assert.strictEqual(n('0 0 31 * *', '2025-01-31T00:00:00Z'), '2025-03-31T00:00:00.000Z');
});

test('rolls over to the next year', () => {
  assert.strictEqual(n('0 0 1 1 *', '2025-12-31T23:59:00Z'), '2026-01-01T00:00:00.000Z');
  assert.strictEqual(n('59 23 31 12 *', '2025-12-31T23:59:00Z'), '2026-12-31T23:59:00.000Z');
});

test('February 29 waits for a leap year, quickly', () => {
  const t0 = performance.now();
  assert.strictEqual(n('0 0 29 2 *', '2025-03-01T00:00:00Z'), '2028-02-29T00:00:00.000Z');
  // 2100 is not a leap year
  assert.strictEqual(n('0 0 29 2 *', '2096-03-01T00:00:00Z'), '2104-02-29T00:00:00.000Z');
  assert.ok(performance.now() - t0 < 200, 'took too long');
});

test('an expression that can never match returns null, quickly', () => {
  const t0 = performance.now();
  assert.strictEqual(next('0 0 30 2 *', at('2025-01-01T00:00:00Z')), null);
  assert.strictEqual(next('0 0 31 4,6,9,11 *', at('2025-01-01T00:00:00Z')), null);
  assert.ok(performance.now() - t0 < 200, 'took too long');
});

test('fields may be separated by several spaces or tabs, with whitespace around', () => {
  assert.strictEqual(n('  30\t9  *   * *  ', '2025-03-10T08:00:00Z'), '2025-03-10T09:30:00.000Z');
});

test('invalid expressions throw', () => {
  const bad = [
    '', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * 32 * *', '* * * 0 *', '* * * 13 *',
    '* * * * 8', '5-1 * * * *', '*/0 * * * *', '1,,2 * * * *', 'a * * * *', '* * * MON *', '* * * * JAN',
    '* * * * SAT-SUN', '1-2-3 * * * *', '*/ * * * *', '-1 * * * *', '1.5 * * * *', '* * * * */x', '*/5/2 * * * *', '1, * * * *',
    '* * * * L', 'L * * * *', '* * L/2 * *', '* * 1-L * *', '* * * * 5#0', '* * * * 5#6', '* * * * #2', '* * * * 8#1',
    '* * * * 1-2#1', '* * * * 8L', '* * * L *',
  ];
  for (const e of bad) assert.throws(() => next(e, at('2025-01-01T00:00:00Z')), Error, JSON.stringify(e));
});

test('L in day of month is the last day of the month', () => {
  assert.strictEqual(n('0 0 L * *', '2024-02-01T00:00:00Z'), '2024-02-29T00:00:00.000Z');
  assert.strictEqual(n('0 0 L * *', '2025-02-28T00:00:00Z'), '2025-03-31T00:00:00.000Z');
  assert.strictEqual(n('0 0 15,L * *', '2025-04-16T00:00:00Z'), '2025-04-30T00:00:00.000Z');
});

test('d#n is the n-th such weekday of the month', () => {
  assert.strictEqual(n('0 0 * * FRI#2', '2025-01-01T00:00:00Z'), '2025-01-10T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * 7#1', '2025-01-01T00:00:00Z'), '2025-01-05T00:00:00.000Z');
  // a month with no fifth Monday is skipped: the next is 2025-03-31
  assert.strictEqual(n('0 0 * * mon#5', '2025-01-01T00:00:00Z'), '2025-03-31T00:00:00.000Z');
});

test('dL is the last such weekday of the month', () => {
  assert.strictEqual(n('0 0 * * 5L', '2025-01-01T00:00:00Z'), '2025-01-31T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * SUNL', '2025-03-01T00:00:00Z'), '2025-03-30T00:00:00.000Z');
  assert.strictEqual(n('0 0 * * 7L', '2025-03-01T00:00:00Z'), '2025-03-30T00:00:00.000Z');
});

test('special day items follow the either/both rule', () => {
  // the 1st or the first Monday
  assert.strictEqual(n('0 0 1 * MON#1', '2025-01-02T00:00:00Z'), '2025-01-06T00:00:00.000Z');
  // L or any Friday
  assert.strictEqual(n('0 0 L * FRI', '2025-01-25T00:00:00Z'), '2025-01-31T00:00:00.000Z');
  assert.strictEqual(n('0 0 L * FRI', '2025-01-31T00:00:00Z'), '2025-02-07T00:00:00.000Z');
  // odd days that are also the second Friday
  assert.strictEqual(n('0 0 */2 * FRI#2', '2025-01-01T00:00:00Z'), '2025-04-11T00:00:00.000Z');
});

test('tz: fields are matched against the wall clock of the zone', () => {
  assert.strictEqual(n('0 9 * * *', '2025-01-15T00:00:00Z', 'America/New_York'), '2025-01-15T14:00:00.000Z');
  assert.strictEqual(n('0 9 * * *', '2025-07-15T00:00:00Z', 'America/New_York'), '2025-07-15T13:00:00.000Z');
  assert.strictEqual(n('0 0 * * *', '2025-01-15T00:00:00Z', 'Asia/Kolkata'), '2025-01-15T18:30:00.000Z');
  // Monday midnight in Auckland (UTC+13 in January) is Sunday 11:00 UTC
  assert.strictEqual(n('0 0 * * MON', '2025-01-01T00:00:00Z', 'Pacific/Auckland'), '2025-01-05T11:00:00.000Z');
  assert.strictEqual(n('0 9 * * *', '2025-01-15T00:00:00Z', 'UTC'), '2025-01-15T09:00:00.000Z');
});

test('tz: a wall-clock time skipped by a DST change never runs', () => {
  // 2025-03-09 02:00-02:59 does not exist in New York
  assert.strictEqual(n('30 2 * * *', '2025-03-08T08:00:00Z', 'America/New_York'), '2025-03-10T06:30:00.000Z');
  assert.strictEqual(n('*/20 * * * *', '2025-03-09T06:50:00Z', 'America/New_York'), '2025-03-09T07:00:00.000Z');
});

test('tz: a wall-clock time that happens twice runs only the first time', () => {
  // 2025-11-02 01:00-01:59 happens twice in New York (05:00-05:59Z, then 06:00-06:59Z)
  assert.strictEqual(n('30 1 * * *', '2025-11-02T04:00:00Z', 'America/New_York'), '2025-11-02T05:30:00.000Z');
  assert.strictEqual(n('30 1 * * *', '2025-11-02T05:30:00Z', 'America/New_York'), '2025-11-03T06:30:00.000Z');
  assert.strictEqual(n('*/30 * * * *', '2025-11-02T05:30:00Z', 'America/New_York'), '2025-11-02T07:00:00.000Z');
  assert.strictEqual(n('45 1 * * *', '2025-11-02T06:10:00Z', 'America/New_York'), '2025-11-03T06:45:00.000Z');
});

test('tz: an unknown time zone throws', () => {
  assert.throws(() => next('0 0 * * *', at('2025-01-01T00:00:00Z'), { tz: 'Mars/Olympus_Mons' }), Error);
});
