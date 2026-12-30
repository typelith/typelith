// Extracting inlinable definitions keeps the ABI contract of what it leaves behind, and an
// invalid module never reaches a native pass.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { dlopen, toBuffer, toString } from 'node:ffi';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { locateTools } from '../../../tools/corpus/toolchain.mjs';
import { Llvm } from '../src/index.ts';

const ROOT = join(import.meta.dirname, '../../..');

const inspect = dlopen(findLibLlvm(), {
  LLVMGetNamedFunction: { arguments: ['pointer', 'string'], return: 'pointer' },
  LLVMGetNamedGlobal: { arguments: ['pointer', 'string'], return: 'pointer' },
  LLVMIsDeclaration: { arguments: ['pointer'], return: 'int32' },
  LLVMGetFunctionCallConv: { arguments: ['pointer'], return: 'int32' },
  LLVMCountParams: { arguments: ['pointer'], return: 'uint32' },
  LLVMGetAttributeCountAtIndex: { arguments: ['pointer', 'uint32'], return: 'uint32' },
  LLVMGetAttributesAtIndex: { arguments: ['pointer', 'uint32', 'buffer'], return: 'void' },
  LLVMIsStringAttribute: { arguments: ['pointer'], return: 'int32' },
  LLVMIsTypeAttribute: { arguments: ['pointer'], return: 'int32' },
  LLVMGetEnumAttributeKind: { arguments: ['pointer'], return: 'uint32' },
  LLVMGetEnumAttributeValue: { arguments: ['pointer'], return: 'uint64' },
  LLVMGetTypeAttributeValue: { arguments: ['pointer'], return: 'pointer' },
  LLVMPrintTypeToString: { arguments: ['pointer'], return: 'pointer' },
  LLVMGetStringAttributeKind: { arguments: ['pointer', 'buffer'], return: 'pointer' },
  LLVMGetStringAttributeValue: { arguments: ['pointer', 'buffer'], return: 'pointer' },
  LLVMDisposeMessage: { arguments: ['pointer'], return: 'void' },
});
const c = inspect.functions;

function sized(read, attribute) {
  const length = new Uint32Array(1);
  const start = read(attribute, new Uint8Array(length.buffer));
  return Buffer.from(toBuffer(start, length[0], true)).toString();
}
function describeAttribute(a) {
  if (c.LLVMIsStringAttribute(a)) return `${sized(c.LLVMGetStringAttributeKind, a)}=${sized(c.LLVMGetStringAttributeValue, a)}`;
  const kind = c.LLVMGetEnumAttributeKind(a);
  if (!c.LLVMIsTypeAttribute(a)) return `${kind}:${c.LLVMGetEnumAttributeValue(a)}`;
  const text = c.LLVMPrintTypeToString(c.LLVMGetTypeAttributeValue(a));
  try { return `${kind}:${toString(text)}`; } finally { c.LLVMDisposeMessage(text); }
}
/** The calling convention and every return, parameter and function attribute of `name`. */
function contract(module, name) {
  const f = c.LLVMGetNamedFunction(module.handle, name);
  assert.notEqual(f, 0n, name);
  const slots = [0xffffffff, 0, ...Array.from({ length: c.LLVMCountParams(f) }, (_, i) => i + 1)];
  return { conv: c.LLVMGetFunctionCallConv(f), slots: slots.map(slot => {
    const cells = new BigUint64Array(c.LLVMGetAttributeCountAtIndex(f, slot));
    if (cells.length) c.LLVMGetAttributesAtIndex(f, slot, new Uint8Array(cells.buffer));
    return [...cells].map(describeAttribute).sort();
  }) };
}

let llvm, spec, machine;
before(() => {
  llvm = Llvm.open(findLibLlvm());
  spec = { triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 2 };
  machine = llvm.targetMachine(spec);
});
after(() => { machine.dispose(); llvm.close(); inspect.lib.close(); });

const parse = (ir, name = 'member.ll') => llvm.parse(typeof ir === 'string' ? Buffer.from(ir) : ir, name);
/** Goes through bitcode, like an archive member. */
function extract(ir, keep, target = machine) {
  const source = parse(ir), dependencies = [];
  let module;
  try { module = parse(source.writeBitcode(), 'member.bc'); } finally { source.dispose(); }
  try { return { bytes: module.extractInlinable(new Set(keep), target, dependencies), dependencies }; }
  finally { module.dispose(); }
}
/** Runs `body` with every LLVMRunPasses counted. */
function countingPasses(body) {
  const real = llvm.api;
  let passes = 0;
  const api = new Proxy(real, { get: (target, name) => name === 'LLVMRunPasses'
    ? (...args) => { passes++; return target.LLVMRunPasses(...args); } : target[name] });
  Object.defineProperty(llvm, 'api', { value: api, configurable: true, writable: true });
  try { body(); } finally { Object.defineProperty(llvm, 'api', { value: real, configurable: true, writable: true }); }
  return passes;
}

const RICH = `
  %pair = type { i64, i64, i64 }
  define signext i8 @narrow(i8 signext %x) { ret i8 %x }
  define zeroext i16 @wide(i16 zeroext %x) { ret i16 %x }
  define void @build(ptr sret(%pair) align 8 %out, ptr byval(%pair) align 8 %in, ptr inreg nonnull noundef align 16 dereferenceable(32) %p) { ret void }
  define fastcc noundef i32 @pure(i32 noundef %x) nounwind willreturn memory(none) "lith-kind"="leaf" { ret i32 %x }
  define void @fail() cold noreturn { unreachable }
  define void @hot(ptr %out, ptr %in, ptr %p) {
    %a = call i8 @narrow(i8 1)
    %b = call i16 @wide(i16 1)
    call void @build(ptr sret(%pair) %out, ptr byval(%pair) %in, ptr %p)
    %c = call fastcc i32 @pure(i32 1)
    call void @use(i8 %a, i16 %b, i32 %c)
    call void @fail()
    unreachable
  }
  declare void @use(i8, i16, i32)`;

describe('extractInlinable keeps the ABI of the functions it does not select', () => {
  test('return, parameter and function attributes, type attributes and calling convention', () => {
    const { bytes, dependencies } = extract(RICH, ['hot']);
    const original = parse(RICH), result = parse(bytes, 'result.bc');
    try {
      for (const name of ['narrow', 'wide', 'build', 'pure', 'fail']) {
        assert.equal(c.LLVMIsDeclaration(c.LLVMGetNamedFunction(result.handle, name)), 1, name);
        assert.deepEqual(contract(result, name), contract(original, name), name);
      }
      assert.deepEqual(dependencies.sort(), ['build', 'fail', 'narrow', 'pure', 'use', 'wide']);
    } finally { original.dispose(); result.dispose(); }
  });

  test('the extracted caller agrees with the real implementation at run time', () => {
    // Only the declaration says that %v is passed by value; without it the caller hands over a pointer.
    const member = `
      %three = type { i64, i64, i64 }
      define i64 @sum(ptr byval(%three) align 8 %v, i8 signext %x) noinline {
        %p1 = getelementptr %three, ptr %v, i32 0, i32 1
        %p2 = getelementptr %three, ptr %v, i32 0, i32 2
        %a = load i64, ptr %v
        %b = load i64, ptr %p1
        %c = load i64, ptr %p2
        %x64 = sext i8 %x to i64
        %ab = add i64 %a, %b
        %abc = add i64 %ab, %c
        %r = add i64 %abc, %x64
        ret i64 %r
      }
      define void @hot(ptr %row) {
        %x64 = load i64, ptr %row
        %x = trunc i64 %x64 to i8
        %r = call i64 @sum(ptr %row, i8 %x)
        store i64 %r, ptr %row
        ret void
      }`;
    const compile = module => {
      try { module.setTarget(machine); module.verify(); module.runPasses('default<O2>', machine); return module.emitObject(machine); }
      finally { module.dispose(); }
    };
    // qsort calls entry(a, b) for two rows of three words, which is how a test can call JIT code.
    const program = parse(`declare void @hot(ptr)
      define i32 @entry(ptr %a, ptr %b) { call void @hot(ptr %a) ret i32 0 }`);
    program.link(extract(member, ['hot']).bytes, 'inline.bc', true);
    const libc = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
      qsort: { arguments: ['buffer', 'uint64', 'uint64', 'pointer'], return: 'void' },
    });
    using dir = mkdtempDisposableSync(join(tmpdir(), 'lith-inline-'));
    const objects = [compile(parse(member)), compile(program)].map((bytes, i) => {
      writeFileSync(join(dir.path, i + '.o'), bytes);
      return join(dir.path, i + '.o');
    });
    const library = join(dir.path, 'program.so');
    execFileSync(locateTools(ROOT, process.env, { archive: false }).clang, ['-shared', '-nostdlib', '-fuse-ld=lld', '-o', library, ...objects, ...(process.platform === 'darwin' ? ['-lSystem'] : [])]);
    const { lib } = dlopen(library);
    try {
      const rows = new BigInt64Array([-3n, 20n, 300n, -3n, 20n, 300n]);
      libc.functions.qsort(rows, 2n, 24n, lib.getSymbol('entry'));
      assert.ok(rows.includes(-3n + 20n + 300n - 3n), `rows ${rows}`);
    } finally { lib.close(); libc.lib.close(); }
  });

  test('a call through an alias becomes a call to the external symbol with the same contract', () => {
    const { bytes, dependencies } = extract(`
      @weak = weak alias i8 (i8), ptr @again
      @again = alias i8 (i8), ptr @impl
      @unused = alias void (), ptr @other
      @local = internal alias i8 (i8), ptr @impl
      define signext i8 @impl(i8 signext %x) { ret i8 %x }
      define void @other() { ret void }
      define i8 @hot(i8 %x) { %a = call i8 @weak(i8 %x) %b = call i8 @local(i8 %a) ret i8 %b }`, ['hot']);
    assert.deepEqual(dependencies.sort(), ['impl', 'weak']);
    const result = parse(bytes, 'result.bc');
    try { assert.deepEqual(contract(result, 'weak').slots, contract(result, 'impl').slots); }
    finally { result.dispose(); }
  });

  test('a data alias that a selected function still needs is refused', () => {
    assert.throws(() => extract(`
      @state = global i64 1
      @other_name = alias i64, ptr @state
      define i64 @hot() { %v = load i64, ptr @other_name ret i64 %v }`, ['hot']), /data alias: other_name/);
  });

  test('COFF comdats stay with the archive', () => {
    const windows = llvm.targetMachine({ triple: 'x86_64-pc-windows-msvc', cpu: 'x86-64-v3', features: '', level: 2 });
    try {
      const { bytes } = extract(`
        $hot = comdat any
        $cold = comdat any
        $data = comdat any
        @data = linkonce_odr constant i64 7, comdat
        define linkonce_odr i64 @cold(i64 zeroext %x) comdat { ret i64 %x }
        define i64 @hot(i64 %x) comdat { %d = load i64, ptr @data %r = call i64 @cold(i64 %d) ret i64 %r }`, ['hot'], windows);
      const result = parse(bytes, 'result.bc');
      try {
        result.verify();
        assert.equal(c.LLVMIsDeclaration(c.LLVMGetNamedFunction(result.handle, 'cold')), 1);
        assert.equal(c.LLVMIsDeclaration(c.LLVMGetNamedGlobal(result.handle, 'data')), 1);
      } finally { result.dispose(); }
    } finally { windows.dispose(); }
  });
});

describe('no invalid module reaches a native pass', () => {
  const INVALID = 'define i32 @bad() { %y = add i32 %x, 1 %x = add i32 1, 2 ret i32 %y }';
  test('an invalid function that extraction keeps', () => {
    assert.equal(countingPasses(() => {
      assert.throws(() => extract(INVALID, ['bad']), /dominate/);
    }), 0);
  });
  test('a module that the rewrite cannot keep valid', () => {
    assert.equal(countingPasses(() => {
      assert.throws(() => extract(`
        @chosen = ifunc i32 (), ptr @resolver
        define ptr @resolver() { ret ptr null }
        define i32 @hot() { %r = call i32 @chosen() ret i32 %r }`, ['hot']), /[Rr]esolver/);
    }), 0);
  });
  test('any pipeline, also after the target was set', () => {
    assert.equal(countingPasses(() => {
      const module = parse(INVALID);
      try {
        module.setTarget(machine);
        assert.throws(() => module.runPasses('default<O2>', machine), /dominate/);
      } finally { module.dispose(); }
    }), 0);
  });
  test('private mutable storage is refused, private constants are kept', () => {
    assert.throws(() => extract(`@counter = internal global i64 0
      define i64 @hot() { %v = load volatile i64, ptr @counter ret i64 %v }`, ['hot']), /private mutable storage: counter/);
    const { bytes } = extract(`@table = private constant [2 x i64] [i64 3, i64 4]
      define i64 @hot(i64 %i) { %p = getelementptr [2 x i64], ptr @table, i64 0, i64 %i %v = load i64, ptr %p ret i64 %v }`, ['hot']);
    assert.ok(bytes.length > 0);
  });
});
