'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { satisfies } = require('../src/range');
const { maxSatisfying, minVersion } = require('../src/resolve');

const yes = (v, r) => assert.strictEqual(satisfies(v, r), true, `${v} should satisfy "${r}"`);
const no = (v, r) => assert.strictEqual(satisfies(v, r), false, `${v} should not satisfy "${r}"`);

test('prerelease identifiers compare numerically when both are numeric', () => {
  yes('1.0.0-beta.10', '>1.0.0-beta.2');
  no('1.0.0-beta.10', '<1.0.0-beta.9');
});

test('numeric identifiers are lower than alphanumeric ones', () => {
  yes('1.0.0-alpha', '>1.0.0-1');
  yes('1.0.0-1', '<1.0.0-alpha');
  yes('1.0.0-alpha.beta', '>1.0.0-alpha.1');
});

test('a release is higher than its prereleases; a shorter prerelease is lower', () => {
  yes('1.0.0', '>1.0.0-rc.1');
  no('1.0.0', '<1.0.0-rc.1');
  yes('1.0.0-alpha.1', '>1.0.0-alpha');
});

test('build metadata is ignored', () => {
  yes('1.2.3+build.5', '=1.2.3');
  yes('1.2.3+build.5', '1.2.3');
});

test('an invalid version satisfies nothing', () => {
  no('1.2', '*');
  no('1.2.3.4', '*');
  no('01.2.3', '*');
  no('1.2.3-01', '>=0.0.0-0');
  no('not a version', '>=0.0.0');
});

test('caret with major above 0', () => {
  yes('1.2.3', '^1.2.3');
  yes('1.99.0', '^1.2.3');
  no('1.2.2', '^1.2.3');
  no('2.0.0', '^1.2.3');
});

test('caret on 0.y.z stays within the minor, on 0.0.z within the patch', () => {
  yes('0.2.9', '^0.2.3');
  no('0.3.0', '^0.2.3');
  no('0.2.2', '^0.2.3');
  yes('0.0.3', '^0.0.3');
  no('0.0.4', '^0.0.3');
});

test('caret with partial versions', () => {
  yes('1.9.0', '^1.2.x');
  no('1.1.0', '^1.2');
  yes('0.0.9', '^0.0');
  no('0.1.0', '^0.0.x');
  yes('0.1.5', '^0.1.x');
  no('0.2.0', '^0.1');
  yes('0.9.9', '^0.x');
  no('1.0.0', '^0');
  yes('1.5.0', '^1');
  no('2.0.0', '^1.x');
});

test('tilde', () => {
  yes('1.2.9', '~1.2.3');
  no('1.3.0', '~1.2.3');
  no('1.2.2', '~1.2.3');
  yes('1.2.0', '~1.2');
  no('1.3.0', '~1.2');
  yes('1.9.0', '~1');
  no('2.0.0', '~1');
  yes('0.2.5', '~0.2.3');
  no('0.3.0', '~0.2.3');
});

test('x-ranges', () => {
  yes('1.0.0', '1.x');
  yes('1.9.9', '1.X');
  no('2.0.0', '1.x');
  yes('1.2.0', '1.2.*');
  no('1.3.0', '1.2.*');
  yes('3.4.5', '*');
  yes('3.4.5', 'x');
  yes('3.4.5', '');
  yes('1.2.9', '1.2');
  yes('1.0.5', '=1');
});

test('comparators with partial versions', () => {
  no('1.2.9', '>1.2');
  yes('1.3.0', '>1.2');
  yes('1.2.0', '>=1.2');
  yes('1.1.9', '<1.2');
  no('1.2.0', '<1.2');
  yes('1.2.9', '<=1.2');
  no('1.3.0', '<=1.2');
  no('1.9.9', '>1');
  yes('2.0.0', '>1');
  yes('1.9.9', '<=1');
  no('2.0.0', '<=1');
});

test('hyphen range with full versions is inclusive', () => {
  yes('1.2.3', '1.2.3 - 2.3.4');
  yes('2.3.4', '1.2.3 - 2.3.4');
  no('2.3.5', '1.2.3 - 2.3.4');
  no('1.2.2', '1.2.3 - 2.3.4');
});

test('hyphen range with a partial lower end', () => {
  yes('1.2.0', '1.2 - 2.3.4');
  no('1.1.9', '1.2 - 2.3.4');
  yes('1.0.0', '1 - 2.3.4');
});

test('hyphen range with a partial upper end', () => {
  yes('2.3.9', '1.2.3 - 2.3');
  no('2.4.0', '1.2.3 - 2.3');
  yes('2.9.9', '1.2.3 - 2');
  no('3.0.0', '1.2.3 - 2');
});

test('whitespace: extra spaces and spaces after operators', () => {
  yes('1.5.0', '  >= 1.2.3    <  2.0.0 ');
  no('2.0.0', '  >= 1.2.3    <  2.0.0 ');
  yes('1.2.5', '~ 1.2.3');
  yes('1.5.0', '^ 1.2.3 || 5.x');
});

test('|| alternatives and AND sets', () => {
  yes('1.2.7', '1.2.7 || >=1.2.9 <2.0.0');
  no('1.2.8', '1.2.7 || >=1.2.9 <2.0.0');
  yes('1.4.6', '1.2.7 || >=1.2.9 <2.0.0');
  no('2.0.0', '1.2.7 || >=1.2.9 <2.0.0');
  yes('0.1.0', '>0.0.9 <0.1.1');
});

test('a prerelease does not satisfy ranges without a prerelease on its tuple', () => {
  no('1.2.4-beta.1', '^1.2.3');
  no('1.2.4-beta.1', '>=1.0.0');
  no('1.2.4-beta.1', '*');
  no('1.2.4-beta.1', '');
  no('1.2.4-beta.1', '1.x');
  no('1.2.3-beta', '<1.2.3');
});

test('a prerelease satisfies a set with a prerelease comparator on the same tuple', () => {
  yes('1.2.3-beta.4', '^1.2.3-beta.2');
  no('1.2.3-beta.1', '^1.2.3-beta.2');
  no('1.2.4-beta.5', '^1.2.3-beta.2');
  yes('1.2.4', '^1.2.3-beta.2');
  yes('1.2.3-beta', '>=1.2.3-alpha <1.2.3');
});

test('the prerelease rule is checked per || set', () => {
  no('1.2.3-beta', '<1.2.3-alpha || >=1.2.0');
  yes('1.2.3-beta', '>=3.0.0 || >1.2.3-alpha <1.3.0');
});

test('tilde and hyphen ranges with prereleases', () => {
  yes('1.2.3-beta.3', '~1.2.3-beta.2');
  yes('1.2.3', '~1.2.3-beta.2');
  no('1.2.4-beta', '~1.2.3-beta.2');
  yes('1.2.3-rc.2', '1.2.3-rc.1 - 1.2.3');
  no('1.2.3-rc.2', '1.2.0 - 1.2.3');
  // upper bounds do not admit prereleases of the next version
  no('2.0.0-0', '^1.2.3');
  no('0.3.0-alpha', '^0.2.3');
  no('1.3.0-beta', '~1.2.3');
});

test('a leading v is accepted on versions and in ranges', () => {
  yes('v1.2.3', '^1.0.0');
  yes('1.2.3', '>=v1.2.0');
});

test('an invalid range throws a TypeError starting with "Invalid range"', () => {
  for (const r of ['abc', '1.2.3.4', '>>1.2.3', '>=1.2.3 <', '1.2.3 -', '^1.x.3-beta']) {
    assert.throws(() => satisfies('1.2.3', r), (e) => e instanceof TypeError && /^Invalid range/.test(e.message), r);
  }
});

test('maxSatisfying orders prereleases correctly', () => {
  assert.strictEqual(maxSatisfying(['1.2.3-beta.2', '1.2.3-beta.10', '1.2.3-beta.9', '1.2.2'], '^1.2.3-beta.1'), '1.2.3-beta.10');
  assert.strictEqual(maxSatisfying(['1.2.3-rc.1', '1.2.3', '1.2.4-alpha'], '~1.2.3-rc.0'), '1.2.3');
  assert.strictEqual(maxSatisfying(['2.0.0', '3.0.0'], '^1.0.0'), null);
});

const mv = (r, want) => assert.strictEqual(minVersion(r), want, `minVersion("${r}")`);

test('minVersion of simple ranges', () => {
  mv('^1.2.3', '1.2.3');
  mv('>=1.2', '1.2.0');
  mv('~1.2', '1.2.0');
  mv('1.x || 2.x', '1.0.0');
  mv('*', '0.0.0');
  mv('<2.0.0', '0.0.0');
});

test('minVersion with > comparators', () => {
  mv('>1.2.3', '1.2.4');
  mv('>1.2', '1.3.0');
  mv('>1.2.3-alpha', '1.2.3-alpha.0');
  mv('>1.0.0-rc.1 <1.0.0', '1.0.0-rc.1.0');
  mv('>=1.2.3-beta >1.2.3-beta.2', '1.2.3-beta.2.0');
});

test('minVersion returns a prerelease when one is the lowest match', () => {
  mv('>=0.0.0-beta', '0.0.0-beta');
  mv('^0.0.0-beta', '0.0.0-beta');
  mv('^1.2.3-beta.2', '1.2.3-beta.2');
  mv('1.2.3-beta', '1.2.3-beta');
  mv('<1.2.3-beta >=1.2.3-alpha', '1.2.3-alpha');
});

test('minVersion finds a prerelease admitted only by an upper bound', () => {
  mv('>1.2.3 <1.2.4-beta', '1.2.4-0');
  mv('>1.2.3 <=1.2.4-0', '1.2.4-0');
  mv('>=1.2.3 <1.2.4-0', '1.2.3');
});

test('minVersion is null when nothing satisfies the range', () => {
  mv('>=2.0.0 <1.0.0', null);
  mv('>*', null);
  mv('>1.2.3 <1.2.4', null);
  mv('<0.0.0', null);
  mv('1.2.3 - 1.2.2', null);
});

test('minVersion looks at every || set', () => {
  mv('>=2.0.0 <1.0.0 || >=3.0.0', '3.0.0');
  mv('>=5.0.0 || ^1.2.3-beta', '1.2.3-beta');
  mv('=1.2.3-beta || 1.2.2', '1.2.2');
});

test('minVersion throws on an invalid range', () => {
  assert.throws(() => minVersion('>>1'), (e) => e instanceof TypeError && /^Invalid range/.test(e.message));
});
