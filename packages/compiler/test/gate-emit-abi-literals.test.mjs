// The emit ABI-literal ratchet catches the forms the first four regexes missed, and only ever shrinks.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { ABI_RUNTIME_FILES, abiLiteralProblems, checkEmitAbiLiterals, scanAbiLiterals } from '../../../tools/gates/emit-abi-literals.mjs';

function tree(t, emit) {
  const root = mkdtempSync(join(tmpdir(), 'abi-lit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'packages/compiler/src/emit'), { recursive: true });
  mkdirSync(join(root, 'packages/compiler/src/mir'), { recursive: true });
  for (const [name, text] of Object.entries(emit)) {
    const file = join(root, 'packages/compiler/src/emit', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  for (const name of ABI_RUNTIME_FILES) {
    const file = join(root, 'crates/lith-runtime/src', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  return root;
}

test('the review forms are all caught, in subdirectories too', t => {
  const root = tree(t, {
    'functions/a.ts': [
      '"  %p = call ptr @lithrt_number_to_string(ptr %heap, double %d, i32 10, i32 2)",',
      '"  switch i32 %kind, label %done [ i32 5, label %num ]",',
      '`  store i32 ${flags}, ptr getelementptr i8, ptr ${g}, i32 4, align 4`,',
      'this.line(`${r1} = icmp eq i32 ${status}, 4`);',
      'cg.failIf(nul, "lithrt_gc_alloc", "7");',
      'export const STACK_SENTINEL = 0x53544b00;',
      'export const HOT_ABORTED_TYPES = 2;',
      'test(`icmp eq i64 ${boxed}, 0`);',
      '"  ret i64 3",',
      '// icmp eq i64 %x, 0 in a comment is not a hit',
    ].join('\n'),
    'b.gen.ts': '"icmp eq i64 %x, 0"',
  });
  const { hits } = scanAbiLiterals(root);
  assert.deepEqual(Object.keys(hits), ['packages/compiler/src/emit/functions/a.ts']);
  assert.deepEqual(hits['packages/compiler/src/emit/functions/a.ts'], {
    'runtime-call-literal': 1, 'switch-case-literal': 1, 'header-gep': 1, 'status-compare': 2, 'copied-abi-const': 2, 'val-literal': 2,
  });
});
test('the ratchet fails on growth and on a stale (too high) baseline, passes at equality', t => {
  const root = tree(t, { 'a.ts': '"  ret i64 3",\n"  ret i64 2",' });
  const scan = scanAbiLiterals(root);
  const f = 'packages/compiler/src/emit/a.ts';
  assert.deepEqual(abiLiteralProblems(scan, { [f]: { 'val-literal': 2 } }), []);
  assert.match(abiLiteralProblems(scan, { [f]: { 'val-literal': 1 } })[0], /2 occurrences, baseline 1/);
  assert.match(abiLiteralProblems(scan, {})[0], /2 occurrences, baseline 0/);
  assert.match(abiLiteralProblems(scan, { [f]: { 'val-literal': 5 } })[0], /lower the baseline/);
});
test('the compiler and runtime have zero covered ABI literals', () => {
  const root = new URL('../../../', import.meta.url).pathname;
  assert.deepEqual(scanAbiLiterals(root).hits, {});
  assert.deepEqual(checkEmitAbiLiterals(root), []);
});

for (const [file, before, after, expected] of [
  ['object/bytes.rs', 'STD_BRAND_TYPED_ARRAY =>', '7 =>', 'bare brand arm'],
  ['object/bytes.rs', 'STD_BRAND_ARRAY_BUFFER |', '8 |', 'bare brand arm'],
  ['object/bytes.rs', '| STD_BRAND_SHARED_ARRAY_BUFFER =>', '| 13 =>', 'bare brand arm'],
  ['object/bytes.rs', 'STD_BRAND_TYPED_ARRAY <<', '1 <<', 'bare brand flag'],
  ['object/bytes.rs', 'slots.add(STD_TYPED_ARRAY_OFFSET_SLOT)', 'slots.add(4)', 'bare std field slot'],
  ['object/bytes.rs', 'fields.add(STD_BUFFER_STATE_TOKEN_SLOT)', 'fields.add(2)', 'bare std field slot'],
  ['object/bytes.rs', 'cast::<Slot>().add(STD_BUFFER_STATE_SLOT)', 'cast::<Slot>().add(2)', 'bare std field slot'],
  ['object/mod.rs', '>> TYPE_STD_BRAND_SHIFT', '>> 3', 'bare brand mask or shift'],
  ['object/mod.rs', '& TYPE_STD_BRAND_MASK', '& 0x7c', 'bare brand mask or shift'],
  ['gc/adopt.rs', 'dst_brand == brand', 'dst_brand == 8', 'bare brand comparison'],
  ['gc/adopt.rs', 'STD_BRAND_SHARED_ARRAY_BUFFER', '0x0c', 'bare brand match'],
  ['gc/debug.rs', 'pub use lith_abi::STACK_SENTINEL;', 'pub const STACK_SENTINEL: u32 = 0x53544b01;', 'hand-copied ABI constant'],
  ['gc/weak.rs', 'super::debug::STACK_SENTINEL', '0x53544b01', 'bare stack count sentinel'],
  // Outside the six original files: the whole runtime is scanned.
  ['inspect_heap.rs', 'STD_BRAND_MAP =>', '9 =>', 'bare brand arm'],
  ['object/native.rs', '(STD_BRAND_TYPED_ARRAY, b"Uint8Array")', '(1, b"Uint8Array")', 'bare brand arm'],
  ['gc/count.rs', '(*root).ref_count == 0', '(*root).ref_count == 0x53544b00', 'bare stack count sentinel'],
  ['isolate/j_tests.rs', 'reply_sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)', 'reply_sab.add(1).cast::<Slot>().add(1)', 'bare std field slot'],
  ['detached/tests.rs', 'dst_u8.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_OFFSET_SLOT)', 'dst_u8.add(1).cast::<Slot>().add(3)', 'bare std field slot'],
]) {
  test('isolated ABI mutation fails the gate: ' + file + ' ' + after, t => {
    const root = tree(t, {});
    const path = 'crates/lith-runtime/src/' + file;
    const source = readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
    assert.deepEqual(checkEmitAbiLiterals(root), []);
    assert.ok(source.includes(before));
    writeFileSync(join(root, path), source.replace(before, after));
    const problems = checkEmitAbiLiterals(root);
    assert.equal(problems.length, 1);
    assert.ok(problems[0].includes(expected), problems[0]);
  });
}

test('ordinary integer arms and reference counts outside a brand match are not hits', t => {
  const root = tree(t, {});
  writeFileSync(join(root, 'crates/lith-runtime/src/number.rs'),
    'fn f() { match radix { 2 => a(), 8 | 16 => b(), _ => {} } if (*p).ref_count == 1 {} }');
  assert.deepEqual(scanAbiLiterals(root).hits, {});
});

test('Val32 tag operations and canonical NaN must come from the ABI', t => {
  const root = tree(t, { 'narrow.ts': ['and i32 %x, 3', 'or i32 %n, 1', 'ashr i32 %s, 2',
    'and i32 %f, -2', 'i32 2143289344'].map(line => JSON.stringify(line)).join(',\n') });
  assert.equal(scanAbiLiterals(root).hits['packages/compiler/src/emit/narrow.ts']['val32-tag'], 5);
});
