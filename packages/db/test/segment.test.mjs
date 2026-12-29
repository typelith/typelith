// @typelith/db's SharedArrayBuffer packets against the Rust side (lith::sab schemas): the Rust writer's SqlRowBatch bytes
// (fixtures/sql-row-batch.bin, pinned by crates/lith-db batch.rs wire_tests) decode here, and the TS writer's
// SqlParameters bytes (fixtures/sql-parameters.bin, parsed by crates/lith-db bind.rs) are produced here exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeSegment, parameters, segmentDone } from '../src/core/segment.ts';
import { SqlError } from '../src/core/errors.ts';
import { SQL_ROW_BATCH_VERSION } from '../src/wire/sql-row-batch.gen.ts';

const fixture = (name) => new URL(`fixtures/${name}`, import.meta.url);

function shared(bytes) {
  const buffer = new SharedArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

test('a SharedArrayBuffer-backed SqlRowBatch with CJK, emoji, INT64, MIXED and BLOB cells decodes', () => {
  const buffer = shared(readFileSync(fixture('sql-row-batch.bin')));
  const batch = decodeSegment(buffer, 7, 5);
  assert.equal(batch.rowCount, 3);
  assert.deepEqual(batch.columns, [
    [1, null, -9007199254740991],
    ['中文', '😀', ''],
    [1.5, 'x', new Uint8Array([255])],
    [1152921504606846976n, -5, null],
    [new Uint8Array([1, 2]), null, new Uint8Array([])],
  ]);
  assert.equal(segmentDone(buffer), true);
});

test('a SqlRowBatch for another cursor, width or schema version is rejected', () => {
  const bytes = readFileSync(fixture('sql-row-batch.bin'));
  assert.throws(() => decodeSegment(shared(bytes), 8, 5), SqlError);
  assert.throws(() => decodeSegment(shared(bytes), 7, 4), SqlError);
  const stale = shared(bytes);
  new Uint32Array(stale, 0, 2)[1] = SQL_ROW_BATCH_VERSION ^ 1;
  assert.throws(() => decodeSegment(stale, 7, 5), SqlError);
  const torn = shared(bytes);
  new Uint32Array(torn, 0, 36)[30] += 4; // the strings section no longer starts on its 8-byte boundary
  assert.throws(() => decodeSegment(torn, 7, 5), SqlError);
});

test('parameters writes the SqlParameters packet the Rust reader parses', () => {
  const buffer = parameters([null, -(2 ** 53) + 1, -(2n ** 63n), 1.5, true, '中文 😀', new Date(86400000), new Uint8Array([0, 255])]);
  assert.ok(buffer instanceof SharedArrayBuffer);
  const bytes = new Uint8Array(buffer);
  if (process.env.LITH_UPDATE_GOLDEN === "1") writeFileSync(fixture('sql-parameters.bin'), bytes);
  assert.deepEqual(bytes, new Uint8Array(readFileSync(fixture('sql-parameters.bin'))));
});
