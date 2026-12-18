'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { apply } = require('../src/patch');

test('add an object member', () => {
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'add', path: '/b', value: 2 }]), { a: 1, b: 2 });
});

test('remove an array element', () => {
  assert.deepStrictEqual(apply({ list: [1, 2, 3] }, [{ op: 'remove', path: '/list/1' }]), { list: [1, 3] });
});

test('replace a nested value', () => {
  assert.deepStrictEqual(apply({ a: { b: { c: 1 } } }, [{ op: 'replace', path: '/a/b/c', value: 'x' }]), { a: { b: { c: 'x' } } });
});
