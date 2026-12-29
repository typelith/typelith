import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { dlopen } from 'node:ffi';
import { defaultCacheDir } from '../../host-node/src/cache-root.mjs';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { remoteShim } from '../../host-node/src/remote-shim.mjs';
import { Llvm, ProgramJit, readRuntimeSymbols } from '../src/index.ts';

describe('a program linked into this process', () => {
  const llvm = Llvm.open(findLibLlvm()), shim = remoteShim({ ...process.env, LITH_HOME: undefined }, defaultCacheDir());
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  const libc = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
    qsort: { arguments: ['buffer', 'uint64', 'uint64', 'pointer'], return: 'void' },
    mmap: { arguments: ['uint64', 'uint64', 'int32', 'int32', 'int32', 'int64'], return: 'uint64' },
    munmap: { arguments: ['uint64', 'uint64'], return: 'int32' },
  });
  after(() => { machine.dispose(); libc.lib.close(); llvm.close(); });
  const object = (name, source) => {
    const module = llvm.parse(Buffer.from(source), name);
    try {
      module.setTarget(machine);
      module.verify();
      module.runPasses('default<O1>', machine);
      return { name, bytes: module.emitObject(machine) };
    } finally { module.dispose(); }
  };
  /** qsort calls `compare(a, b)`, which is how a test can call JIT code. */
  const sorted = (compare) => {
    const values = new Int32Array([3, 1, 2]);
    libc.functions.qsort(values, 3n, 4n, compare);
    return [...values];
  };

  test('it sees the symbols of the runtime table and gives its four entries', () => {
    const host = new ProgramJit(llvm, shim), macro = new ProgramJit(llvm, shim);
    try {
      host.load(new Map(), [object('host.o', `
        @direction = global i32 -1
        @host_name = private constant [14 x i8] c"host_direction"
        @function_name = private constant [12 x i8] c"host_compare"
        define i32 @compare(ptr %a, ptr %b) {
          %x = load i32, ptr %a
          %y = load i32, ptr %b
          %d = sub i32 %x, %y
          %sign = load i32, ptr @direction
          %r = mul i32 %d, %sign
          ret i32 %r
        }
        @host_symbols = private constant [1 x { ptr, i64, ptr }] [{ ptr, i64, ptr } { ptr @host_name, i64 14, ptr @direction }]
        @platform_symbols = private constant [1 x { ptr, i64, ptr }] [{ ptr, i64, ptr } { ptr @function_name, i64 12, ptr @compare }]
        @platform_table = private constant { i64, ptr, ptr } { i64 1, ptr @platform_symbols, ptr null }
        @runtime_only = constant { i64, ptr, ptr } { i64 1, ptr @host_symbols, ptr null }
        @host_table = constant { i64, ptr, ptr } { i64 1, ptr @host_symbols, ptr @platform_table }`)]);
      assert.deepEqual([...readRuntimeSymbols(host.lookup('runtime_only'))], [['host_direction', host.lookup('direction')]]);
      assert.equal(readRuntimeSymbols(host.lookup('host_table')).size, 2);
      const entries = macro.loadProgram(host.lookup('host_table'), [object('macro.o', `
        declare i32 @host_compare(ptr, ptr)
        @lithprog_info = constant i64 11
        define i32 @lithprog_init(ptr %iso, i32 %entry) { ret i32 0 }
        define i32 @lithprog_checkpoint(ptr %iso) { ret i32 0 }
        define void @lithprog_report(ptr %iso, i64 %exc) { ret void }
        define i32 @macro_compare(ptr %a, ptr %b) {
          %r = call i32 @host_compare(ptr %a, ptr %b)
          ret i32 %r
        }`)]);
      assert.equal(macro.lookup('host_direction'), host.lookup('direction'));
      assert.ok(entries.info !== 0n && entries.init !== 0n && entries.checkpoint !== 0n && entries.report !== 0n);
      assert.deepEqual(sorted(macro.lookup('macro_compare')), [3, 2, 1]);
      assert.throws(() => macro.lookup('nothing'), /lookup nothing: .*not found/i);
    } finally { macro.dispose(); host.dispose(); }
  });

  // With a mapping for each object, the second one lands behind what this test maps, and its 32-bit offset does not reach.
  test('its objects reach each other when the memory around the first is taken',
    { skip: process.platform !== 'linux' && 'NOT RUN: the free memory of the process is read from /proc/self/maps' }, () => {
      const jit = new ProgramJit(llvm, shim), taken = [];
      try {
        jit.load(new Map(), [
          object('data.o', '@sign = hidden global i32 -1'),
          object('code.o', `@sign = external hidden global i32
            define i32 @compare(ptr %a, ptr %b) {
              %x = load i32, ptr %a
              %y = load i32, ptr %b
              %d = sub i32 %x, %y
              %s = load i32, ptr @sign
              %r = mul i32 %d, %s
              ret i32 %r
            }`)]);
        const near = jit.lookup('sign'), reach = 9n << 29n; // 4.5 GiB; adrp on arm64 reaches 4
        const low = near > reach + 65536n ? near - reach : 65536n, high = near + reach;
        // Takes every gap between two mappings, again until none is left: other threads of the process map and unmap, too.
        const takeGaps = () => {
          const before = taken.length;
          const maps = readFileSync('/proc/self/maps', 'utf8').trim().split('\n').map(line => /^(\w+)-(\w+)/.exec(line).slice(1).map(x => BigInt('0x' + x)));
          for (let i = 1; i < maps.length; i++) {
            const start = maps[i - 1][1] > low ? maps[i - 1][1] : low, end = maps[i][0] < high ? maps[i][0] : high;
            // PROT_NONE; MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED_NOREPLACE
            if (end > start && libc.functions.mmap(start, end - start, 0, 0x104022, -1, 0n) === start) taken.push([start, end - start]);
          }
          return taken.length > before;
        };
        assert.ok(takeGaps());
        for (let i = 0; i < 20 && takeGaps(); i++);
        assert.deepEqual(sorted(jit.lookup('compare')), [3, 2, 1]);
      } finally {
        for (const [address, size] of taken) libc.functions.munmap(address, size);
        jit.dispose();
      }
    });

  test('a program that does not fit is refused with the limit', () => {
    const jit = new ProgramJit(llvm, shim);
    try {
      jit.load(new Map(), [object('large.o', '@large = global [1073741824 x i8] zeroinitializer')]);
      assert.throws(() => jit.lookup('large'), /lookup large: .*does not fit into its \d+ MiB of memory/);
    } finally { jit.dispose(); }
    const huge = new ProgramJit(llvm, shim);
    try {
      const bytes = { length: 2 ** 31 };
      assert.throws(() => huge.load(new Map(), [{ name: 'huge.o', bytes }]), /too large to be linked in memory: it would need \d+ MiB, the limit is 2047 MiB/);
    } finally { huge.dispose(); }
  });
});
