// Every native LLVM resource has one owner, is released once, and is not used afterwards.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { defaultCacheDir } from '../../host-node/src/cache-root.mjs';
import { remoteShim } from '../../host-node/src/remote-shim.mjs';
import { Llvm, ProgramJit } from '../src/index.ts';

/** Opens LLVM with every native call logged. `faults[name]` replaces a call; it gets the real one and its arguments. */
function open(faults = {}) {
  const llvm = Llvm.open(findLibLlvm());
  const real = llvm.api, calls = [];
  const api = new Proxy(real, { get: (target, name) => (...args) => {
    calls.push(name);
    return faults[name] ? faults[name](target[name], ...args) : target[name](...args);
  } });
  for (const holder of [llvm, llvm.loaded]) {
    if (Object.getOwnPropertyDescriptor(holder, 'api')) Object.defineProperty(holder, 'api', { value: api });
  }
  const count = name => calls.filter(call => call === name).length;
  const spec = { triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 };
  return { llvm, calls, count, spec };
}
/** What was acquired must have been released exactly as often, by us or by the C call that consumed it. */
function assertBalanced(count) {
  const parsed = count('LLVMParseIRInContext') + count('LLVMParseBitcodeInContext2');
  assert.equal(count('LLVMContextCreate'), count('LLVMContextDispose'), 'contexts');
  assert.ok(count('LLVMDisposeModule') + count('LLVMLinkModules2') <= parsed, 'modules');
  assert.equal(count('LLVMCreateTargetMachine'), count('LLVMDisposeTargetMachine'), 'machines');
  assert.equal(count('LLVMCreateTargetDataLayout'), count('LLVMDisposeTargetData'), 'data layouts');
  assert.equal(count('LLVMCreatePassBuilderOptions'), count('LLVMDisposePassBuilderOptions'), 'pass options');
}
const shim = () => remoteShim({ ...process.env, LITH_HOME: undefined }, defaultCacheDir());
const SOURCE = Buffer.from('define i32 @answer() { ret i32 42 }');

describe('handles are dead after dispose', () => {
  test('Module', () => {
    const { llvm, calls, count, spec } = open();
    const machine = llvm.targetMachine(spec), module = llvm.parse(SOURCE, 'a.ll');
    module.dispose();
    module.dispose();
    const before = calls.length;
    const uses = {
      verify: () => module.verify(),
      setTarget: () => module.setTarget(machine),
      comdatSections: () => module.comdatSections(),
      runPasses: () => module.runPasses('globaldce', machine),
      link: () => module.link(SOURCE, 'b.ll'),
      extractInlinable: () => module.extractInlinable(new Set(['answer']), machine),
      definedFunctions: () => module.definedFunctions(),
      writeBitcode: () => module.writeBitcode(),
      emitObject: () => module.emitObject(machine),
      handle: () => module.handle,
    };
    // Every public method is in the list, so a new one cannot miss the check.
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(module)).filter(name =>
      !['constructor', 'dispose', 'nameOf', 'declareFunction'].includes(name));
    assert.deepEqual(Object.keys(uses).sort(), methods.sort());
    for (const [name, use] of Object.entries(uses)) assert.throws(use, /Module has been disposed/, name);
    assert.equal(calls.length, before, 'no native call');
    machine.dispose();
    llvm.close();
    assertBalanced(count);
  });

  test('TargetMachine, also as an argument', () => {
    const { llvm, calls, count, spec } = open();
    const machine = llvm.targetMachine(spec), module = llvm.parse(SOURCE, 'a.ll');
    module.verify();
    machine.dispose();
    machine.dispose();
    const before = calls.length;
    for (const use of [() => machine.dataLayout(), () => machine.handle, () => module.setTarget(machine),
      () => module.runPasses('globaldce', machine), () => module.emitObject(machine),
      () => module.extractInlinable(new Set(["answer"]), machine)]) {
      assert.throws(use, /TargetMachine has been disposed/);
    }
    assert.equal(calls.length, before, 'no native call');
    module.dispose();
    llvm.close();
    assertBalanced(count);
  });

  test('Llvm stays open while something borrows it, and is dead once closed', () => {
    const { llvm, spec } = open();
    const machine = llvm.targetMachine(spec), module = llvm.parse(SOURCE, 'a.ll'), jit = new ProgramJit(llvm, shim());
    for (const borrower of [machine, module, jit]) {
      assert.throws(() => llvm.close(), /still in use/);
      assert.match(llvm.hostTriple(), /-/);
      borrower.dispose();
    }
    llvm.close();
    llvm.close();
    assert.throws(() => llvm.hostTriple(), /closed/);
    assert.throws(() => llvm.parse(SOURCE, 'b.ll'), /closed/);
    assert.throws(() => llvm.targetMachine(spec), /closed/);
    assert.throws(() => llvm.initTargets(spec.triple), /closed/, "a registered architecture");
    assert.throws(() => new ProgramJit(llvm, shim()), /closed/);
  });
});

describe('failures keep the balance', () => {
  const failing = {
    'the pass call throws': [{ LLVMRunPasses() { throw new Error('ffi broke'); } }, /ffi broke/,
      (llvm, module, machine) => module.runPasses('globaldce', machine)],
    'the pipeline is unknown': [{}, /no-such-pass/, (llvm, module, machine) => module.runPasses('no-such-pass', machine)],
    'text IR does not parse': [{}, /junk/, llvm => llvm.parse(Buffer.from('junk'), 'junk.ll')],
    'bitcode does not parse': [{}, /bitcode/, llvm => llvm.parse(Buffer.from([0x42, 0x43, 0xc0, 0xde, 1, 2, 3, 4]), 'junk.bc')],
    'a linked source does not parse': [{}, /junk/, (llvm, module) => module.link(Buffer.from('junk'), 'junk.ll')],
    'linking finds a duplicate symbol': [{}, /failed to link/, (llvm, module) => module.link(SOURCE, 'again.ll')],
    'the object cannot be emitted': [{ LLVMTargetMachineEmitToMemoryBuffer() { throw new Error('emit broke'); } }, /emit broke/,
      (llvm, module, machine) => module.emitObject(machine)],
    'the data layout cannot be set': [{ LLVMSetModuleDataLayout() { throw new Error('layout broke'); } }, /layout broke/,
      (llvm, module, machine) => module.setTarget(machine)],
  };
  for (const [name, [faults, error, act]] of Object.entries(failing)) {
    test(name, () => {
      const { llvm, count, spec } = open(faults);
      const machine = llvm.targetMachine(spec), module = llvm.parse(SOURCE, 'a.ll');
      assert.throws(() => act(llvm, module, machine), error);
      module.dispose();
      machine.dispose();
      llvm.close();
      assertBalanced(count);
    });
  }
});

test('a disposed program is dead, and one is loaded only once', () => {
  const { llvm, spec } = open();
  const machine = llvm.targetMachine(spec), module = llvm.parse(SOURCE, 'a.ll');
  module.setTarget(machine);
  const objects = [{ name: 'a.o', bytes: module.emitObject(machine) }], jit = new ProgramJit(llvm, shim());
  module.dispose();
  machine.dispose();
  jit.load(new Map(), objects);
  assert.notEqual(jit.lookup('answer'), 0n);
  assert.throws(() => jit.load(new Map(), objects), /has a program/);
  jit.dispose();
  jit.dispose();
  for (const use of [() => jit.lookup('answer'), () => jit.load(new Map(), objects)]) assert.throws(use, /disposed/);
  llvm.close();
});
