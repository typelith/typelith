import test from 'node:test';
import assert from 'node:assert/strict';
import { publishTables } from '../../dist/host/native/hot-tables.js';

const revision = (word, name, record) => ({words:[word], exact:[], names:[name], ids:[1], icons:record});
function session() {
  const uploads = [];
  return { uploads, compositor: {publishTables: (...args) => uploads.push(args)}, classCache:new Map(), iconData:'' };
}

test('HOT_COMMIT publishes coverage and stable icon slots only in the owning session', () => {
  const a = session(), b = session();
  let current = revision('p-4', 'one', 'p0000t');
  a.readTables = b.readTables = () => JSON.stringify(current);
  publishTables(a, [1]); publishTables(b, [1]);
  current = revision('p-8', 'two', 'p1111t');
  assert.ok(a.words.has('p-4'));
  publishTables(a); publishTables(a);
  assert.deepEqual(a.uploads, [[[1], 'p0000t'], [[], 'p0000tp1111t']]);
  assert.equal(a.iconIds.get('two'), 2);
  assert.ok(!a.iconIds.has('one'));
  assert.ok(a.words.has('p-8'));
  assert.equal(b.iconIds.get('one'), 1);
  assert.ok(!b.words.has('p-8'));
  current = revision('p-2', 'alias', 'p0000t');
  publishTables(a);
  assert.equal(a.iconIds.get('alias'), 1);
  assert.equal(a.uploads.length, 2);
});

test('a failed upload, an invalid table and disposal leave the session as it was', () => {
  const a = session();
  let current = revision('p-4', 'one', 'p0000t');
  a.readTables = () => JSON.stringify(current);
  const { publishTables: upload } = a.compositor;
  a.compositor.publishTables = () => { throw Error('upload failed'); };
  assert.throws(() => publishTables(a, [1]), /upload failed/);
  a.compositor.publishTables = upload;
  current = { ...current, ids: [2] };
  assert.throws(() => publishTables(a, [1]), /invalid icon index/);
  a.disposed = true;
  publishTables(a, [1]);
  assert.deepEqual(a.uploads, []);
  assert.equal(a.revision, undefined);
  assert.equal(a.iconData, '');
  assert.equal(a.words, undefined);
});
