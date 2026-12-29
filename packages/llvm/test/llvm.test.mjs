// Unit tests of the LLVM seam (through ffi). Needs libLLVM 23 (LITH_LIBLLVM / LITH_LLVM, see libllvm.mjs of host-node); without it the whole test fails, no skips.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { Llvm } from '../src/index.ts';

const hello = readFileSync(new URL('./simple.ll', import.meta.url));
let llvm;
let spec;

before(() => {
  llvm = Llvm.open(findLibLlvm());
  const triple = llvm.hostTriple();
  const features = triple.startsWith('x86_64') ? '' : '+v8a';
  spec = { triple, cpu: triple.startsWith('x86_64') ? 'x86-64-v3' : 'apple-m1', features, level: 2 };
});
after(() => llvm.close());

function compile(source, pipeline) {
  const machine = llvm.targetMachine(spec);
  const module = llvm.parse(source, 'unit.ll');
  try {
    module.verify();
    module.setTarget(machine);
    if (pipeline) module.runPasses(pipeline, machine);
    return module.emitObject(machine);
  } finally {
    module.dispose();
    machine.dispose();
  }
}

describe('llvm via ffi', () => {
  test('host triple and data layout', () => {
    assert.match(llvm.hostTriple(), /^(arm64|aarch64|x86_64)-/);
    assert.match(llvm.targetDataLayout(spec), /^e-m:/);
  });

  test('IR → object (O2 pipeline)', () => {
    const object = compile(hello, 'default<O2>');
    assert.ok(object.length > 200);
    const magic = Buffer.from(object.subarray(0, 4)).toString('hex');
    assert.ok(['cffaedfe', '7f454c46'].includes(magic), `object magic ${magic}`);
  });

  // An explicit section name (the per-function .text.<name> that lets --gc-sections drop a function) must not
  // stop the cold, never-returning functions from landing in .text.unlikely.*
  test('Linux objects name cold functions into .text.unlikely and the rest into .text', () => {
    const triple = llvm.hostTriple().startsWith('x86_64') ? 'x86_64-unknown-linux-gnu' : 'aarch64-unknown-linux-gnu';
    const machine = llvm.targetMachine({ ...spec, triple, cpu: 'generic', features: '', level: 1 });
    const module = llvm.parse(Buffer.from(`declare void @abort()
      define void @fails() cold noinline noreturn { call void @abort() unreachable }
      define i32 @works(i32 %x) { ret i32 %x }`), 'cold.ll');
    try {
      module.setTarget(machine);
      const text = Buffer.from(module.emitObject(machine)).toString('latin1');
      assert.ok(text.includes('.text.unlikely.fails'), 'cold function section');
      assert.ok(text.includes('.text.works') && !text.includes('.text.unlikely.works'), 'hot function section');
    } finally { module.dispose(); machine.dispose(); }
  });

  test('output is deterministic across contexts and runs', () => {
    const a = compile(hello, 'default<O2>');
    const b = compile(hello, 'default<O2>');
    assert.deepEqual(Buffer.from(a), Buffer.from(b));
  });

  test('bitcode round trip keeps the object identical', () => {
    const machine = llvm.targetMachine(spec);
    const first = llvm.parse(hello, 'unit.ll');
    first.setTarget(machine);
    const bitcode = first.writeBitcode();
    const direct = first.emitObject(machine);
    first.dispose();
    const second = llvm.parse(bitcode, 'unit.bc');
    second.setTarget(machine);
    const viaBitcode = second.emitObject(machine);
    second.dispose();
    machine.dispose();
    assert.deepEqual(Buffer.from(direct), Buffer.from(viaBitcode));
  });

  test('invalid IR reports LLVM’s message and leaks nothing fatal', () => {
    assert.throws(() => llvm.parse(Buffer.from('define i32 @f() { ret i64 0 }'), 'bad.ll').verify(), /./);
    assert.throws(() => llvm.parse(Buffer.from('this is not IR'), 'junk.ll'), /junk\.ll: .*expected/);
  });

  test('unknown pass pipeline is an error, not a crash', () => {
    const machine = llvm.targetMachine(spec);
    const module = llvm.parse(hello, 'unit.ll');
    assert.throws(() => module.runPasses('no-such-pass', machine), /no-such-pass/);
    module.dispose();
    machine.dispose();
  });

  test('bad target and bad level', () => {
    assert.throws(() => llvm.targetMachine({ ...spec, level: 7 }), /expected 0\.\.3/);
    assert.throws(() => llvm.targetMachine({ ...spec, triple: 'riscv64-unknown-linux-gnu' }), /unsupported target architecture/);
  });

  test('link and drop unreferenced internal functions', () => {
    const module = llvm.parse(Buffer.from('define i32 @a() { ret i32 1 }\ndefine internal i32 @b() { ret i32 2 }\n'), 'a.ll');
    module.link(Buffer.from('define i32 @c() { ret i32 3 }\n'), 'c.ll');
    assert.deepEqual(module.definedFunctions(), ['a', 'b', 'c']);
    const machine = llvm.targetMachine(spec);
    module.setTarget(machine);
    module.runPasses('globaldce', machine);
    assert.deepEqual(module.definedFunctions(), ['a', 'c']);
    module.dispose();
    machine.dispose();
  });
});
