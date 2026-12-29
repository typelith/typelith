// One symbol has one call ABI per unit. UnitBuilder records the full `ret (params)` of every function reference and
// of every function the unit defines, and stops the compile with a MirIce on any disagreement instead of keeping whichever
// declaration came first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MirIce } from '../src/mir/verification/ice.ts';
import { UnitBuilder } from '../src/emit/ir/m5-unit.ts';

import { CodeGen } from '../src/emit/functions/m5-codegen.ts';
import { REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_VALUE, REP_VOID } from '../src/mir/ir/ops.ts';

const conflict = /ICE \[u\]: conflicting signatures for @"?f"?/;
const ice = re => err => err instanceof MirIce && re.test(err.message);

test('the same extern function with two call signatures is a MirIce', () => {
  const u = new UnitBuilder('u');
  u.useExternFn('f', 'i64', ['ptr', 'ptr', 'i64']);
  assert.throws(() => u.useExternFn('f', 'i64', ['ptr', 'i64', 'i64']), ice(conflict));
  assert.throws(() => u.useExternFn('f', 'i32', ['ptr', 'ptr', 'i64']), ice(conflict));
  assert.throws(() => u.useExternFn('f', 'i64', ['ptr', 'ptr']), ice(conflict));
  // Attributes and names are not part of the type.
  u.useExternFn('f', 'i64', ['ptr', 'ptr nocapture', 'i64']);
  assert.match(u.finish('').llText, /^declare i64 @"?f"?\(ptr, ptr, i64\)$/m);
});

test('a call signature that disagrees with this unit\'s own define is a MirIce, in either order', () => {
  const before = new UnitBuilder('u');
  before.useExternFn('f', 'i64', ['ptr', 'i64']);
  assert.throws(() => before.define('f', { ret: 'i64', linkage: 'hidden', params: ['ptr %iso', 'ptr %p'] }, 'entry:\n  ret i64 0\n}'), ice(conflict));
  const after = new UnitBuilder('u');
  after.define('f', { ret: 'zeroext i1', linkage: 'hidden', params: ['ptr noundef %iso', '{ i32, i32 } %pair'] }, 'entry:\n  ret i1 0\n}');
  assert.throws(() => after.useExternFn('f', 'i64', ['ptr', '{ i32, i32 }']), ice(conflict));
  after.useExternFn('f', 'i1', ['ptr', '{ i32, i32 }']);
  after.useExternFn('f', 'zeroext i1', ['ptr noundef', '{ i32, i32 } %pair']);
  assert.doesNotMatch(after.finish('').llText, /declare/);
});

test('define text must carry the header of the symbol it defines', () => {
  const u = new UnitBuilder('u');
  assert.throws(() => u.define('f', { ret: 'i64', params: ['ptr %iso'] }, 'define hidden i64 @g(ptr %iso) {\nentry:\n  ret i64 0\n}'), ice(/does not start with its define header/));
});

test('data and function references of one symbol conflict; address-only references never do', () => {
  const data = new UnitBuilder('u');
  data.useExternData('f', 'i32');
  assert.throws(() => data.useExternFn('f', 'i64', ['ptr']), ice(conflict));
  assert.throws(() => data.useExternData('f', 'i32', true), ice(conflict));
  const addr = new UnitBuilder('u');
  addr.useExternAddress('f');
  addr.useExternFn('f', 'i64', ['ptr', 'ptr', 'i64']);
  addr.useExternAddress('f');
  assert.throws(() => addr.useExternFn('f', 'i64', ['ptr', 'i64', 'i64']), ice(conflict));
  assert.match(addr.finish('').llText, /^declare i64 @"?f"?\(ptr, ptr, i64\)$/m);
  const only = new UnitBuilder('u');
  only.useExternAddress('f');
  assert.match(only.finish('').llText, /^declare void @"?f"?\(\.\.\.\)$/m);
});

for (const [rep, type] of [[REP_BOOL, 'i1'], [REP_I32, 'i32'], [REP_I64, 'i64'], [REP_F32, 'float'], [REP_F64, 'double']]) {
  test(`direct ${type} checks the independent exception bit before reading the payload`, () => {
    const pair = `{ ${type}, i1 }`;
    const cg = new CodeGen(new UnitBuilder('u'));
    assert.equal(cg.codec.llRetType(rep), pair);
    assert.equal(cg.codec.exceptionResult(rep), `{ ${type} zeroinitializer, i1 true }`);
    const value = cg.checkedResult('%raw', rep);
    cg.returnDirect(rep, value);
    const ir = cg.lines.join('\n');
    assert.ok(ir.includes(`extractvalue ${pair} %raw, 1`));
    assert.match(ir, /br i1 %\w+, label %exc, label %ok/);
    assert.ok(ir.indexOf(`${value} = extractvalue ${pair} %raw, 0`) > ir.indexOf('br i1'));
    assert.ok(ir.includes(`insertvalue ${pair} zeroinitializer, ${type} ${value}, 0`));
    assert.doesNotMatch(ir, /bitcast|icmp|lithrt_isolate_exception/);
  });
}

test('direct void carries only the flag and Value and Ref stay in one register', () => {
  const cg = new CodeGen(new UnitBuilder('u'));
  assert.equal(cg.codec.llRetType(REP_VOID), 'i1');
  assert.equal(cg.codec.exceptionResult(REP_VOID), 'true');
  assert.equal(cg.codec.llRetType(REP_VALUE), 'i64');
  assert.equal(cg.codec.llRetType(REP_REF), 'ptr');
  assert.equal(cg.checkedResult('%failed', REP_VOID), '');
  assert.match(cg.lines.join('\n'), /br i1 %failed, label %exc/);
});
