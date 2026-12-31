// A closed program as a shared library of this process: it exports its entries and takes what it calls in its host from a table of
// the host, by name (driver/toolchain/program-library.ts, llvm/src/program.ts).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { dlopen } from 'node:ffi';
import { locateTools } from '../../../tools/corpus/toolchain.mjs';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { Llvm, loadProgramLibrary, readRuntimeSymbols } from '../src/index.ts';
import { linkProgramLibrary } from '../../compiler/src/driver/toolchain/program-library.ts';

const ROOT = join(import.meta.dirname, '../../..');

const apple = process.platform === 'darwin';
const SHARED = apple ? '-dynamiclib' : '-shared';

/** The names a shared library leaves to be found in other objects: the dynamic symbol table of ELF64, or what nm says of Mach-O. */
function undefinedSymbols(file) {
  if (apple) return execFileSync('/usr/bin/nm', ['-u', file], { encoding: 'utf8' }).split('\n').filter(line => line !== '');
  const d = readFileSync(file), u64 = at => Number(d.readBigUInt64LE(at));
  const sections = Array.from({ length: d.readUInt16LE(0x3c) }, (_, i) => u64(0x28) + i * d.readUInt16LE(0x3a));
  const table = sections.find(at => d.readUInt32LE(at + 4) === 11); // SHT_DYNSYM
  const strings = u64(sections[d.readUInt32LE(table + 0x28)] + 0x18), names = [];
  for (let at = u64(table + 0x18) + u64(table + 0x38); at < u64(table + 0x18) + u64(table + 0x20); at += u64(table + 0x38)) {
    if (d.readUInt16LE(at + 6) !== 0) continue;
    const name = strings + d.readUInt32LE(at);
    names.push(d.toString('utf8', name, d.indexOf(0, name)));
  }
  return names;
}

describe('a program library', { skip: process.platform === 'win32' && 'requires Linux or macOS: no program library has run on Windows' }, () => {
  const llvm = Llvm.open(findLibLlvm()), host = createNodeCliHost();
  const triple = llvm.hostTriple();
  const tc = { linker: locateTools(ROOT, process.env, { archive: false }).clang };
  const machine = llvm.targetMachine({ triple, cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  const libc = dlopen(apple ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', { qsort: { arguments: ['buffer', 'uint64', 'uint64', 'pointer'], return: 'void' } });
  const dir = mkdtempDisposableSync(join(tmpdir(), 'lith-program-library-'));
  after(() => { machine.dispose(); libc.lib.close(); llvm.close(); dir.remove(); });
  let made = 0;
  const object = source => {
    const module = llvm.parse(Buffer.from(source), 'a.ll');
    try {
      module.setTarget(machine);
      module.verify();
      module.runPasses('default<O1>', machine);
      const file = join(dir.path, `${made++}.o`);
      writeFileSync(file, module.emitObject(machine));
      return file;
    } finally { module.dispose(); }
  };
  // The host: a library with a table as lithrt_runtime_symbols gives it, and what the table points at
  const hostFile = join(dir.path, 'host.so');
  const hostSource = object(`
    @sign = global i32 -1
    @name_compare = private constant [12 x i8] c"host_compare"
    @name_guard = private constant [10 x i8] c"host_guard"
    @guard = private constant i8 0
    define i32 @compare(ptr %a, ptr %b) {
      %x = load i32, ptr %a
      %y = load i32, ptr %b
      %d = sub i32 %x, %y
      %s = load i32, ptr @sign
      %r = mul i32 %d, %s
      ret i32 %r
    }
    @platform = private constant [1 x { ptr, i64, ptr }] [{ ptr, i64, ptr } { ptr @name_compare, i64 12, ptr @compare }]
    @platform_table = constant { i64, ptr, ptr } { i64 1, ptr @platform, ptr null }
    @rows = private constant [1 x { ptr, i64, ptr }] [{ ptr, i64, ptr } { ptr @name_guard, i64 10, ptr @guard }]
    @host_table = constant { i64, ptr, ptr } { i64 1, ptr @rows, ptr @platform_table }`);
  host.run(tc.linker, [SHARED, '-nostdlib', '-fuse-ld=lld', '-o', hostFile, hostSource, ...(apple ? ['-lSystem'] : [])]);
  const outer = dlopen(hostFile);
  after(() => outer.lib.close());
  const table = outer.lib.getSymbol('host_table');

  /** A program whose checkpoint is a comparator, so that qsort can call it. */
  const link = async (compare, names = new Set(readRuntimeSymbols(table).keys())) => {
    const objects = [object(`
      @host_guard = external global i8
      @lithprog_info = constant ptr @host_guard
      declare i32 @${compare}(ptr, ptr)
      define i32 @lithprog_init(ptr %iso, i32 %entry) { ret i32 0 }
      define i32 @lithprog_checkpoint(ptr %a, ptr %b) {
        %r = call i32 @${compare}(ptr %a, ptr %b)
        ret i32 %r
      }
      define void @lithprog_report(ptr %iso, i64 %exc) { ret void }`)];
    const output = join(dir.path, `${made++}.so`);
    await linkProgramLibrary(host, tc, objects, names, 'host_guard', triple, dir.path, output);
    return output;
  };
  const sorted = compare => {
    const values = new Int32Array([3, 1, 2]);
    libc.functions.qsort(values, 3n, 4n, compare);
    return [...values];
  };

  test('two programs in one process call the host through their own slots', async () => {
    const first = loadProgramLibrary(await link('host_compare'), table, process.platform), second = loadProgramLibrary(await link('host_compare'), table, process.platform);
    try {
      assert.notEqual(first.entries.checkpoint, second.entries.checkpoint);
      assert.deepEqual(sorted(first.entries.checkpoint), [3, 2, 1]);
      first.close();
      assert.deepEqual(sorted(second.entries.checkpoint), [3, 2, 1]);
    } finally { second.close(); }
  });

  // A copy of unknown length becomes a call of memcpy, which the program's text does not name
  const copying = async names => {
    const file = join(dir.path, `${made++}.so`);
    await linkProgramLibrary(host, tc, [object(`
      declare void @llvm.memcpy.p0.p0.i64(ptr, ptr, i64, i1)
      @lithprog_info = constant i64 0
      define i32 @lithprog_init(ptr %to, ptr %from, i64 %n) {
        call void @llvm.memcpy.p0.p0.i64(ptr %to, ptr %from, i64 %n, i1 false)
        ret i32 0
      }
      define i32 @lithprog_checkpoint(ptr %iso) { ret i32 0 }
      define void @lithprog_report(ptr %iso, i64 %exc) { ret void }`)], names, 'host_guard', triple, dir.path, file);
    return file;
  };

  test('nothing in it is left undefined: a C function that LLVM calls is taken from the host, by name, or the link fails', async () => {
    assert.deepEqual(undefinedSymbols(await copying(new Set(['memcpy']))), []);
    assert.deepEqual(undefinedSymbols(await link('host_compare')), []);
    await assert.rejects(copying(new Set()), /undefined symbol: memcpy/);
  });

  test('a name that is more than a symbol is refused, not written into the assembly', async () => {
    const odd = 'f:\\n ret\\n';
    const file = object(`
      declare void @"f:\\0A ret\\0A"()
      define void @lithprog_init() {
        call void @"f:\\0A ret\\0A"()
        ret void
      }`);
    await assert.rejects(linkProgramLibrary(host, tc, [file], new Set([odd.replaceAll('\\n', '\n')]), 'host_guard', triple, dir.path,
      join(dir.path, 'odd.so')), /not a symbol name/);
  });

  test('a name that the host does not have refuses the library before it runs', async () => {
    const lacking = await link('host_missing', new Set(['host_missing', 'host_guard']));
    assert.throws(() => loadProgramLibrary(lacking, table, process.platform), /needs host_missing, which this runtime does not have/);
    const guarded = await link('host_compare', new Set(['host_compare', 'host_guard']));
    // The platform half of the table has the function but not the guard
    assert.throws(() => loadProgramLibrary(guarded, outer.lib.getSymbol('platform_table'), process.platform), /needs host_guard/);
  });
});

// No Windows host runs the tests: only the link is checked, cross, with lld-link
test('a program library for Windows links with lld-link and exports what the loader reads', { skip: process.platform !== 'linux' && 'Linux only: the cross link is checked there' }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'lith-program-library-coff-'));
  const triple = 'x86_64-pc-windows-msvc', source = join(dir.path, 'p.c'), object = join(dir.path, 'p.obj'), library = join(dir.path, 'p.dll');
  // Floating point and a frame of more than a page make the two references that only Windows has
  writeFileSync(source, `__declspec(noinline) void host_call(char*);
extern char guard_byte;
void* lithprog_info(void) { return &guard_byte; }
double lithprog_init(double x) { char big[20000]; big[0] = 1; host_call(big); return x * 1.5 + big[1]; }
void lithprog_checkpoint(void) {}
void lithprog_report(void) {}
`);
  execFileSync('clang', ['--target=' + triple, '-c', '-O1', source, '-o', object]);
  // These tools take their form from their name, and the pinned LLVM has each under its ELF name alone
  for (const [tool, name] of [['ld.lld', 'lld-link'], ['llvm-readelf', 'llvm-readobj']]) {
    symlinkSync(realpathSync(execFileSync('clang', ['-print-prog-name=' + tool], { encoding: 'utf8' }).trim()), join(dir.path, name));
  }
  const host = createNodeCliHost();
  // The clang of a Nix shell passes the shell's ELF search paths, which lld-link takes for input files
  for (const name of Object.keys(process.env)) if (/^NIX_.*LDFLAGS/.test(name)) delete process.env[name];
  await linkProgramLibrary(host, { linker: 'clang', linkerFlags: ['--target=' + triple, '-fuse-ld=lld', '-B' + dir.path] },
    [object], new Set(['host_call', '__chkstk']), 'guard_byte', triple, dir.path, library);
  const exports = execFileSync(join(dir.path, 'llvm-readobj'), ['--coff-exports', '--coff-imports', library], { encoding: 'utf8' });
  for (const name of ['lithprog_info', 'lithprog_init', 'lithprog_checkpoint', 'lithprog_report', 'lith_slot_count', 'lith_slots', 'lith_imports']) assert.ok(exports.includes('Name: ' + name), name);
  assert.ok(!exports.includes('Import {'), 'it imports nothing: ' + exports);
});
