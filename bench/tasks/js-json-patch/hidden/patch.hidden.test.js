'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { apply, applyWithInverse } = require('../src/patch');

/** Asserts that apply throws an Error naming operation `index`. */
function fails(doc, patch, index) {
  assert.throws(
    () => apply(doc, patch),
    (e) => e instanceof Error && e.index === index && new RegExp(`\\boperation ${index}\\b`).test(e.message),
    `expected operation ${index} to fail: ${JSON.stringify(patch)}`,
  );
}

/** Applies with an inverse, and checks the inverse undoes the patch. */
function roundTrip(doc, patch) {
  const before = JSON.parse(JSON.stringify(doc));
  const { document: out, inverse } = applyWithInverse(doc, patch);
  assert.deepStrictEqual(out, apply(doc, patch));
  assert.ok(Array.isArray(inverse));
  assert.deepStrictEqual(apply(out, inverse), before);
  return { out, inverse };
}

test('the input document and patch are never modified', () => {
  const doc = { a: { b: [1, 2, 3] }, c: 'x' };
  const patch = [
    { op: 'add', path: '/a/b/1', value: 9 },
    { op: 'remove', path: '/c' },
    { op: 'move', from: '/a/b', path: '/d' },
    { op: 'replace', path: '/a', value: { z: [1] } },
  ];
  const docCopy = JSON.parse(JSON.stringify(doc));
  const patchCopy = JSON.parse(JSON.stringify(patch));
  apply(doc, patch);
  assert.deepStrictEqual(doc, docCopy);
  assert.deepStrictEqual(patch, patchCopy);
  fails(doc, [{ op: 'remove', path: '/a/b/0' }, { op: 'remove', path: '/nope' }], 1);
  assert.deepStrictEqual(doc, docCopy);
});

test('the result shares no objects with the input document or the patch', () => {
  const doc = { keep: { n: 1 }, list: [{ m: 1 }] };
  const value = { deep: { v: 1 } };
  const out = apply(doc, [{ op: 'add', path: '/new', value }]);
  out.keep.n = 2;
  out.list[0].m = 2;
  out.new.deep.v = 2;
  assert.deepStrictEqual(doc, { keep: { n: 1 }, list: [{ m: 1 }] });
  assert.deepStrictEqual(value, { deep: { v: 1 } });
  const empty = apply(doc, []);
  assert.notStrictEqual(empty, doc);
  assert.deepStrictEqual(empty, doc);
});

test('add sets or replaces an object member and inserts into arrays', () => {
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'add', path: '/a', value: 2 }]), { a: 2 });
  assert.deepStrictEqual(apply({ a: [1, 2, 3] }, [{ op: 'add', path: '/a/1', value: 'x' }]), { a: [1, 'x', 2, 3] });
  assert.deepStrictEqual(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/2', value: 3 }]), { a: [1, 2, 3] });
  assert.deepStrictEqual(apply({ a: [1, 2] }, [{ op: 'add', path: '/a/-', value: 3 }]), { a: [1, 2, 3] });
  assert.deepStrictEqual(apply([], [{ op: 'add', path: '/-', value: null }]), [null]);
});

test('add beyond the end of an array or under a missing parent fails', () => {
  fails({ a: [1, 2] }, [{ op: 'add', path: '/a/3', value: 3 }], 0);
  fails({ a: {} }, [{ op: 'add', path: '/a/b/c', value: 1 }], 0);
  fails({ a: 'str' }, [{ op: 'add', path: '/a/b', value: 1 }], 0);
  fails({ a: null }, [{ op: 'add', path: '/a/b', value: 1 }], 0);
});

test('add, replace and test with path "" act on the whole document', () => {
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'add', path: '', value: [1] }]), [1]);
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'replace', path: '', value: 'x' }]), 'x');
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'test', path: '', value: { a: 1 } }]), { a: 1 });
  fails({ a: 1 }, [{ op: 'remove', path: '' }], 0);
  // the document may be any JSON value
  assert.strictEqual(apply(5, [{ op: 'replace', path: '', value: 6 }]), 6);
  assert.strictEqual(apply(null, [{ op: 'test', path: '', value: null }]), null);
  fails('text', [{ op: 'add', path: '/a', value: 1 }], 0);
  fails(7, [{ op: 'test', path: '/0', value: 7 }], 0);
});

test('remove deletes members and array elements, and the target must exist', () => {
  assert.deepStrictEqual(apply({ a: 1, b: 2 }, [{ op: 'remove', path: '/a' }]), { b: 2 });
  assert.deepStrictEqual(apply([1, 2, 3], [{ op: 'remove', path: '/0' }]), [2, 3]);
  fails({ a: 1 }, [{ op: 'remove', path: '/b' }], 0);
  fails([1, 2], [{ op: 'remove', path: '/2' }], 0);
  fails([1, 2], [{ op: 'remove', path: '/-' }], 0);
});

test('replace needs an existing target', () => {
  assert.deepStrictEqual(apply({ a: [1, 2] }, [{ op: 'replace', path: '/a/1', value: 5 }]), { a: [1, 5] });
  fails({ a: 1 }, [{ op: 'replace', path: '/b', value: 1 }], 0);
  fails({ a: [1] }, [{ op: 'replace', path: '/a/1', value: 1 }], 0);
  fails({ a: [1] }, [{ op: 'replace', path: '/a/-', value: 1 }], 0);
});

test('move removes first, then adds at the path', () => {
  assert.deepStrictEqual(apply({ a: 1, b: { c: 2 } }, [{ op: 'move', from: '/a', path: '/b/d' }]), { b: { c: 2, d: 1 } });
  assert.deepStrictEqual(apply(['a', 'b', 'c'], [{ op: 'move', from: '/0', path: '/2' }]), ['b', 'c', 'a']);
  assert.deepStrictEqual(apply(['a', 'b', 'c'], [{ op: 'move', from: '/2', path: '/0' }]), ['c', 'a', 'b']);
  assert.deepStrictEqual(apply(['a', 'b', 'c'], [{ op: 'move', from: '/0', path: '/-' }]), ['b', 'c', 'a']);
  assert.deepStrictEqual(apply({ a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/b' }]), { b: 1 });
  fails(['a', 'b'], [{ op: 'move', from: '/0', path: '/2' }], 0);
  // the path is resolved after the removal, so indexes have shifted
  assert.deepStrictEqual(apply({ arr: ['a', {}, {}] }, [{ op: 'move', from: '/arr/0', path: '/arr/1/x' }]), { arr: [{}, { x: 'a' }] });
  // a child may be moved onto its parent
  assert.deepStrictEqual(apply({ a: { b: 1 } }, [{ op: 'move', from: '/a/b', path: '/a' }]), { a: 1 });
  // and onto the whole document
  assert.deepStrictEqual(apply({ a: { b: 1 }, c: 2 }, [{ op: 'move', from: '/a', path: '' }]), { b: 1 });
});

test('move into its own child fails; a path that only shares characters is fine', () => {
  fails({ a: { b: {} } }, [{ op: 'move', from: '/a', path: '/a/b/c' }], 0);
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/ab' }]), { ab: 1 });
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/a~1b' }]), { 'a/b': 1 });
  // the whole document is a prefix of every other location
  fails({ a: 1 }, [{ op: 'move', from: '', path: '/x' }], 0);
});

test('move to the same location changes nothing, but from must exist', () => {
  assert.deepStrictEqual(apply({ a: [1, 2] }, [{ op: 'move', from: '/a/1', path: '/a/1' }]), { a: [1, 2] });
  fails({ a: 1 }, [{ op: 'move', from: '/x', path: '/x' }], 0);
  fails({ a: 1 }, [{ op: 'move', from: '/x', path: '/y' }], 0);
});

test('copy adds an independent deep copy', () => {
  const out = apply({ a: { x: [1] } }, [{ op: 'copy', from: '/a', path: '/b' }]);
  assert.deepStrictEqual(out, { a: { x: [1] }, b: { x: [1] } });
  out.b.x.push(2);
  assert.deepStrictEqual(out.a, { x: [1] });
  assert.deepStrictEqual(apply([1, 2], [{ op: 'copy', from: '/1', path: '/0' }]), [2, 1, 2]);
  fails({ a: 1 }, [{ op: 'copy', from: '/b', path: '/c' }], 0);
  assert.deepStrictEqual(apply({ a: 1 }, [{ op: 'copy', from: '', path: '/x' }]), { a: 1, x: { a: 1 } });
});

test('test compares JSON values deeply', () => {
  const doc = { n: 1, s: '1', arr: [1, { k: 'v' }], obj: { a: 1, b: [true, null] }, z: null };
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/obj', value: { b: [true, null], a: 1 } }]), doc);
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/arr', value: [1, { k: 'v' }] }]), doc);
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/z', value: null }]), doc);
  fails(doc, [{ op: 'test', path: '/n', value: '1' }], 0);
  fails(doc, [{ op: 'test', path: '/s', value: 1 }], 0);
  fails(doc, [{ op: 'test', path: '/arr', value: [{ k: 'v' }, 1] }], 0);
  fails(doc, [{ op: 'test', path: '/obj', value: { a: 1 } }], 0);
  fails(doc, [{ op: 'test', path: '/obj', value: { a: 1, b: [true, null], c: 1 } }], 0);
  fails(doc, [{ op: 'test', path: '/arr', value: { 0: 1, 1: { k: 'v' } } }], 0);
  fails(doc, [{ op: 'test', path: '/missing', value: null }], 0);
});

test('a failing operation names its index and nothing is applied', () => {
  const doc = { a: 1 };
  const patch = [
    { op: 'add', path: '/b', value: 2 },
    { op: 'replace', path: '/a', value: 5 },
    { op: 'test', path: '/a', value: 1 },
  ];
  fails(doc, patch, 2);
  assert.deepStrictEqual(doc, { a: 1 });
});

test('pointer escapes: ~1 is "/", ~0 is "~", decoded so "~01" is "~1"', () => {
  const doc = { 'a/b': 1, 'm~n': 2, '~1': 3, '/': 4 };
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/a~1b', value: 1 }]), doc);
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/m~0n', value: 2 }]), doc);
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/~01', value: 3 }]), doc);
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/~1', value: 4 }]), doc);
  fails(doc, [{ op: 'test', path: '/m~2n', value: 2 }], 0);
  fails(doc, [{ op: 'add', path: '/x~', value: 2 }], 0);
  // a pointer must be empty or start with "/"
  fails({ a: 1 }, [{ op: 'replace', path: 'a', value: 2 }], 0);
  fails({ a: 1 }, [{ op: 'copy', from: 'a', path: '/b' }], 0);
});

test('the empty string is a valid member name', () => {
  assert.deepStrictEqual(apply({ '': 1 }, [{ op: 'replace', path: '/', value: 2 }]), { '': 2 });
  assert.deepStrictEqual(apply({ a: {} }, [{ op: 'add', path: '/a/', value: 3 }]), { a: { '': 3 } });
});

test('array indexes must be plain decimal numbers without leading zeros', () => {
  const doc = { a: [10, 20, 30] };
  assert.deepStrictEqual(apply(doc, [{ op: 'test', path: '/a/0', value: 10 }]), doc);
  for (const t of ['01', '1e0', '-1', '+1', ' 1', '1.0', 'x', '']) {
    fails(doc, [{ op: 'test', path: `/a/${t}`, value: 20 }], 0);
  }
  // on an object they are ordinary member names
  assert.deepStrictEqual(apply({ '01': 'z' }, [{ op: 'test', path: '/01', value: 'z' }]), { '01': 'z' });
});

test('on arrays, "-" exists only as the last token of an add, move or copy path', () => {
  const doc = { arr: [{ x: 1 }] };
  fails(doc, [{ op: 'add', path: '/arr/-/x', value: 1 }], 0);
  fails(doc, [{ op: 'test', path: '/arr/-', value: { x: 1 } }], 0);
  fails(doc, [{ op: 'move', from: '/arr/-', path: '/y' }], 0);
  assert.deepStrictEqual(apply(doc, [{ op: 'copy', from: '/arr/0', path: '/arr/-' }]), { arr: [{ x: 1 }, { x: 1 }] });
});

test('"-" is an ordinary member name on objects', () => {
  assert.deepStrictEqual(apply({}, [{ op: 'add', path: '/-', value: 1 }]), { '-': 1 });
  assert.deepStrictEqual(apply({ '-': 1 }, [{ op: 'remove', path: '/-' }]), {});
});

test('__proto__ and other inherited names are ordinary members', () => {
  const out = apply({}, [{ op: 'add', path: '/__proto__', value: { polluted: true } }]);
  assert.strictEqual(Object.getPrototypeOf(out), Object.prototype);
  assert.ok(Object.prototype.hasOwnProperty.call(out, '__proto__'));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), JSON.parse('{"__proto__":{"polluted":true}}'));
  assert.strictEqual({}.polluted, undefined);
  fails({}, [{ op: 'test', path: '/constructor', value: null }], 0);
  fails({}, [{ op: 'remove', path: '/toString' }], 0);
  fails({}, [{ op: 'replace', path: '/hasOwnProperty', value: 1 }], 0);
});

test('malformed operations fail with their index', () => {
  fails({}, [{ op: 'add', path: '/a', value: 1 }, { op: 'frobnicate', path: '/a' }], 1);
  fails({}, [{ op: 'add', value: 1 }], 0);
  fails({}, [{ op: 'add', path: '/a' }], 0);
  fails({ a: 1 }, [{ op: 'replace', path: '/a' }], 0);
  fails({ a: 1 }, [{ op: 'test', path: '/a' }], 0);
  fails({ a: 1 }, [{ op: 'move', path: '/b' }], 0);
  fails({ a: 1 }, [{ op: 'copy', path: '/b' }], 0);
  fails({}, [{ path: '/a', value: 1 }], 0);
  fails({}, [{ op: 'add', path: 5, value: 1 }], 0);
  fails({}, [{ op: 'test', path: '', value: {} }, null], 1);
  fails({ a: 1 }, [{ op: 'move', from: 1, path: '/b' }], 0);
  assert.deepStrictEqual(apply({}, [{ op: 'add', path: '/a', value: null }]), { a: null });
});

test('a patch that is not an array throws', () => {
  assert.throws(() => apply({}, { op: 'add', path: '/a', value: 1 }), Error);
});

const inv = (doc, patch) => applyWithInverse(doc, patch).inverse;

test('inverse form: add, remove and replace', () => {
  const doc = { a: 1, list: ['p', 'q', 'r'], 'a/b': [] };
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '/x', value: 1 }]), [{ op: 'remove', path: '/x' }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '/a', value: 2 }]), [{ op: 'replace', path: '/a', value: 1 }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '/list/-', value: 's' }]), [{ op: 'remove', path: '/list/3' }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '/a~1b/-', value: 0 }]), [{ op: 'remove', path: '/a~1b/0' }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'remove', path: '/list/1' }]), [{ op: 'add', path: '/list/1', value: 'q' }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'replace', path: '', value: 0 }]), [{ op: 'replace', path: '', value: doc }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '', value: 0 }]), [{ op: 'replace', path: '', value: doc }]);
});

test('inverse form: move, copy, test, and reversed order', () => {
  const doc = { a: 1, b: 2, list: ['p', 'q', 'r'] };
  assert.deepStrictEqual(inv(doc, [{ op: 'move', from: '/list/0', path: '/list/-' }]), [
    { op: 'remove', path: '/list/2' },
    { op: 'add', path: '/list/0', value: 'p' },
  ]);
  assert.deepStrictEqual(inv(doc, [{ op: 'move', from: '/a', path: '/b' }]), [
    { op: 'replace', path: '/b', value: 2 },
    { op: 'add', path: '/a', value: 1 },
  ]);
  assert.deepStrictEqual(inv(doc, [{ op: 'move', from: '/a', path: '/a' }]), []);
  // the old document of the add is the one after the removal
  assert.deepStrictEqual(inv({ a: { b: 1 }, c: 2 }, [{ op: 'move', from: '/a', path: '' }]), [
    { op: 'replace', path: '', value: { c: 2 } },
    { op: 'add', path: '/a', value: { b: 1 } },
  ]);
  assert.deepStrictEqual(inv({ arr: ['a', {}, {}] }, [{ op: 'move', from: '/arr/0', path: '/arr/1/x' }]), [
    { op: 'remove', path: '/arr/1/x' },
    { op: 'add', path: '/arr/0', value: 'a' },
  ]);
  assert.deepStrictEqual(inv(doc, [{ op: 'copy', from: '/a', path: '/c' }]), [{ op: 'remove', path: '/c' }]);
  assert.deepStrictEqual(inv(doc, [{ op: 'test', path: '/a', value: 1 }]), []);
  assert.deepStrictEqual(inv(doc, [{ op: 'add', path: '/x', value: 1 }, { op: 'test', path: '/x', value: 1 }, { op: 'replace', path: '/b', value: 5 }]), [
    { op: 'replace', path: '/b', value: 2 },
    { op: 'remove', path: '/x' },
  ]);
});

test('inverse: object add, replace and remove', () => {
  const doc = { a: 1, b: { c: [1, 2] } };
  roundTrip(doc, [{ op: 'add', path: '/x', value: { y: 1 } }]);
  roundTrip(doc, [{ op: 'add', path: '/a', value: 'overwritten' }]);
  roundTrip(doc, [{ op: 'replace', path: '/b', value: 0 }]);
  roundTrip(doc, [{ op: 'remove', path: '/b/c' }]);
});

test('inverse: array add, remove and replace, including "-"', () => {
  const doc = { list: ['a', 'b', 'c'] };
  roundTrip(doc, [{ op: 'add', path: '/list/1', value: 'x' }]);
  roundTrip(doc, [{ op: 'add', path: '/list/-', value: 'x' }]);
  roundTrip(doc, [{ op: 'add', path: '/list/-', value: 'x' }, { op: 'add', path: '/list/-', value: 'y' }, { op: 'remove', path: '/list/0' }]);
  roundTrip(doc, [{ op: 'remove', path: '/list/1' }, { op: 'replace', path: '/list/0', value: 'z' }]);
});

test('inverse: move within arrays and between objects', () => {
  roundTrip({ a: { b: 1 } }, [{ op: 'move', from: '/a/b', path: '/a' }]);
  roundTrip({ arr: ['a', {}, {}] }, [{ op: 'move', from: '/arr/0', path: '/arr/1/x' }]);
  roundTrip(['a', 'b', 'c', 'd'], [{ op: 'move', from: '/0', path: '/2' }]);
  roundTrip(['a', 'b', 'c', 'd'], [{ op: 'move', from: '/3', path: '/1' }]);
  roundTrip(['a', 'b', 'c', 'd'], [{ op: 'move', from: '/1', path: '/-' }]);
  roundTrip({ a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/b' }]);
  roundTrip({ a: { list: [1, 2] }, b: {} }, [{ op: 'move', from: '/a/list/0', path: '/b/first' }]);
  roundTrip({ a: [1, 2] }, [{ op: 'move', from: '/a/1', path: '/a/1' }]);
});

test('inverse: a long mixed patch round-trips', () => {
  roundTrip({ a: [1], b: 'old' }, [{ op: 'copy', from: '/a', path: '/b' }, { op: 'copy', from: '/a', path: '/a/0' }]);
  roundTrip({ a: 1 }, [{ op: 'add', path: '', value: 'scalar' }, { op: 'add', path: '', value: { b: 2 } }]);
  const doc = { users: [{ name: 'ann', tags: ['x'] }, { name: 'bob', tags: [] }], meta: { v: 1, 'a/b': { '~': 0 } } };
  roundTrip(doc, [
    { op: 'add', path: '/users/0/tags/-', value: 'y' },
    { op: 'move', from: '/users/1', path: '/users/0' },
    { op: 'copy', from: '/users/1/tags', path: '/meta/tags' },
    { op: 'replace', path: '/meta/v', value: 2 },
    { op: 'remove', path: '/meta/a~1b/~0' },
    { op: 'add', path: '/meta/a~1b/~0~1', value: [] },
    { op: 'move', from: '/meta/a~1b', path: '/moved' },
    { op: 'test', path: '/meta/tags', value: ['x', 'y'] },
    { op: 'remove', path: '/users/1/tags/0' },
  ]);
});

test('the inverse shares no objects with the result', () => {
  const { out, inverse } = roundTrip({ a: { x: 1 }, list: [{ k: 1 }] }, [
    { op: 'move', from: '/a', path: '/b' },
    { op: 'move', from: '/list/0', path: '/list/-' },
  ]);
  out.b.x = 99;
  out.list[0].k = 99;
  // the inverse holds its own copies of the moved values, so it restores the originals
  assert.deepStrictEqual(apply(out, inverse), { a: { x: 1 }, list: [{ k: 1 }] });
  const r = applyWithInverse({ a: { x: 1 } }, [{ op: 'replace', path: '/a', value: { y: 2 } }]);
  r.document.a.y = 3;
  assert.deepStrictEqual(apply(r.document, r.inverse), { a: { x: 1 } });
});

test('applyWithInverse fails like apply', () => {
  const doc = { a: 1 };
  assert.throws(
    () => applyWithInverse(doc, [{ op: 'remove', path: '/a' }, { op: 'remove', path: '/a' }]),
    (e) => e.index === 1 && /\boperation 1\b/.test(e.message),
  );
  assert.deepStrictEqual(doc, { a: 1 });
});
