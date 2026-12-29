import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as abi from '../src/emit/ir/m5-abi.gen.ts';

const rust = readFileSync(new URL('../../../crates/lith-abi/src/abi.gen.rs', import.meta.url), 'utf8');
test('the closure prefix includes code and ext before captures', () => {
  assert.equal(abi.OFF_CLOSURE_CODE, 8);
  assert.equal(abi.OFF_CLOSURE_EXT, 16);
  assert.equal(abi.OFF_CLOSURE_SLOTS, 24);
  assert.equal(abi.CLOSURE_PREFIX_SLOTS, 2);
  assert.equal(abi.OFF_SLOTS + 8 * abi.CLOSURE_PREFIX_SLOTS, abi.OFF_CLOSURE_SLOTS);
  assert.match(rust, /assert!\(core::mem::offset_of!\(ClosureObject<\[Slot; 0\]>, slots\) == 24\)/);
});
test('metadata field indices and LLVM types preserve the C ABI', () => {
  assert.equal(abi.TYPE_INFO_PREORDER_FIELD, 5);
  assert.equal(abi.TYPE_INFO_NATIVE_NAME_FIELD, 12);
  assert.equal(abi.LL_TYPE_INFO, '{ i32, i32, i32, ptr, ptr, i32, i32, i32, i32, ptr, ptr, ptr, ptr }');
  assert.match(rust, /assert!\(core::mem::size_of::<TypeInfo>\(\) == 80\)/);
  assert.match(rust, /assert!\(core::mem::offset_of!\(TypeInfo, preorder\) == 32\)/);
  assert.match(rust, /assert!\(core::mem::offset_of!\(TypeInfo, native_name\) == 72\)/);
  // The runtime reads only MethodInfo.invoke; FunctionInfo keeps name / length for fn.name / fn.length
  assert.equal(abi.LL_METHOD_INFO, '{ ptr }');
  assert.match(rust, /assert!\(core::mem::size_of::<MethodInfo>\(\) == 8\)/);
  assert.equal(abi.LL_FUNCTION_INFO, '{ ptr, i32, i32 }');
  assert.equal(abi.FUNCTION_INFO_LENGTH_FIELD, 1);
  assert.match(rust, /assert!\(core::mem::size_of::<FunctionInfo>\(\) == 16\)/);
});
test('every generated struct field is covered by a compile-time offset assertion', () => {
  let fields = 0;
  for (const [, name, body] of rust.matchAll(/pub struct (\w+)[^\n]* \{\n([\s\S]*?)\n\}/g)) {
    for (const [, field] of body.matchAll(/^\s+(?:pub )?(\w+):/gm)) {
      assert.match(rust, new RegExp(`offset_of!\\(${name}(?:<[^\\n]*>)?, ${field}\\)`), `${name}.${field}`);
      fields++;
    }
  }
  assert.ok(fields > 100);
});
