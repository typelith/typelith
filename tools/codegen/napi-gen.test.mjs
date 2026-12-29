// Gate-style checks of the Node-API symbol table: the source list is complete against the official headers of
// the running Node, it has exactly 145 napi_* + 11 node_api_* in eight groups, and every rendered file is current.
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { derive, render, sourceList, validate, GROUPS, NAPI_COUNT, NODE_API_COUNT } from './napi-gen.mjs';

test('source list: 145 napi_* + 11 node_api_*, every group of the plan complete', () => {
  const list = sourceList();
  validate(list);
  assert.equal(list.napiVersion, 10);
  assert.equal(list.symbols.length, NAPI_COUNT + NODE_API_COUNT);
  assert.deepEqual(GROUPS.map(([, n]) => n), [19, 41, 26, 18, 7, 14, 11, 20]);
});

test('rendered Rust table and linker export lists are current', () => {
  for (const [file, text] of render(sourceList())) {
    assert.ok(existsSync(file), `${file} is missing: run node tools/codegen/napi-gen.mjs`);
    assert.equal(readFileSync(file, 'utf8'), text, `${file} is stale: run node tools/codegen/napi-gen.mjs`);
  }
});

test('source list equals the declarations of node_api.h at NAPI_VERSION 8 and 10 (clang -E)', () => {
  // The pinned Node distribution ships its headers next to the binary (include/node); no headers is a failure, not a skip.
  const include = join(dirname(process.execPath), '..', 'include', 'node');
  assert.ok(existsSync(join(include, 'node_api.h')), `no Node-API headers at ${include}`);
  assert.deepEqual(derive(include), sourceList());
});
