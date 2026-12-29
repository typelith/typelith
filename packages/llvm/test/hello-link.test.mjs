// Gate: a hand-written .ll (written only against the contract between runtime and program, without any front end) is compiled to an object file through ffi, linked with lld against liblith.a and the allocator, and its output is correct.
// Needs libLLVM 23, clang + lld (the bin directory of LITH_LLVM, or Homebrew's llvm@23) and a built liblith.a (LITH_LIBLITH_A, default target/<triple>/lith/liblith_prebuild.a).
// Anything missing fails the whole test with a message; nothing is skipped.
import { rustTriple } from "../../compiler/src/util/target.ts";
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { findLibLlvm } from '../../host-node/src/libllvm.mjs';
import { Llvm } from '../src/index.ts';
import { plainArchive } from '../../host-node/src/checkout-archive.mjs';
import { compileAllocator } from '../../host-node/src/allocator.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const RUST_TRIPLE = rustTriple(process.platform, process.arch);
// System libraries that linking liblith.a needs (output of `rustc --print native-static-libs`; the driver reads them from the link rows of the .a manifest instead)
const SYSTEM_LIBS = process.platform === 'darwin'
  ? ['-lc++', '-framework', 'CoreFoundation', '-framework', 'Security', '-framework', 'SystemConfiguration']
  : ['-lpthread', '-ldl', '-lm'];
const CPU = { 'darwin-arm64': 'apple-m1', 'linux-x64': 'x86-64-v3', 'linux-arm64': 'generic' }[`${process.platform}-${process.arch}`];

function need(path, what) {
  assert.ok(path && existsSync(path), `missing ${what}: ${path ?? '(not set)'}`);
  return path;
}

function llvmBin(name) {
  const dirs = [process.env.LITH_LLVM, '/opt/homebrew/opt/llvm@23/bin'].filter(Boolean);
  const dir = dirs.find(d => existsSync(join(d, name)));
  assert.ok(dir, `${name} not found; looked at: ${dirs.join(', ') || '(LITH_LLVM not set)'}`);
  return join(dir, name);
}

describe('hello: hand-written .ll → ffi → lld → run', () => {
  let work;
  before(() => { work = mkdtempSync(join(tmpdir(), 'lith-hello-')); });
  after(() => rmSync(work, { recursive: true, force: true }));

  // TypeInfo 88 → 80 B and MethodInfo 16 → 8 B. A program still carrying the layout guard of the
  // older tables (`lith_layout_v40f2181bddc33566`) must not link against the current liblith.a.
  for (const wrong of ['lith_layout_v0123456789abcdef', 'lith_layout_v40f2181bddc33566']) test(`a program built against another layout (${wrong}) does not link`, () => {
    const archive = need(process.env.LITH_LIBLITH_A ?? plainArchive(root, RUST_TRIPLE), 'liblith.a');
    const names = execFileSync(llvmBin('llvm-nm'), ['--defined-only', '--extern-only', archive], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    assert.ok(!names.includes(wrong), `liblith.a still defines ${wrong}`);
    const source = readFileSync(new URL('./hello.ll.in', import.meta.url), 'utf8')
      .replaceAll('@LAYOUT_SYMBOL@', wrong).replaceAll('@LAYOUT_HASH@', '1');
    const llvm = Llvm.open(findLibLlvm());
    const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: CPU, features: '', level: 2 });
    const module = llvm.parse(Buffer.from(source), 'wrong.ll');
    module.setTarget(machine);
    const object = join(work, `${wrong}.o`);
    writeFileSync(object, module.emitObject(machine));
    module.dispose();
    machine.dispose();
    llvm.close();
    const clang = llvmBin('clang');
    const allocator = join(work, `lithalloc-${wrong}.o`);
    compileAllocator(clang, join(root, 'crates/lith-runtime/allocator/system.c'), allocator);
    const link = spawnSync(clang, ['-fuse-ld=lld', object, allocator, archive, '-o', join(work, wrong), ...SYSTEM_LIBS], { encoding: 'utf8' });
    assert.notEqual(link.status, null, link.signal);
    assert.notEqual(link.status, 0, 'linking should have failed');
    assert.match(link.stderr, new RegExp(`undefined symbol: _?${wrong}`));
  });

  test('prints the line and exits 0', () => {
    const archive = need(process.env.LITH_LIBLITH_A ?? plainArchive(root, RUST_TRIPLE), 'liblith.a (first node tools/build/archive-check.mjs --build)');
    // Layout guard symbol lith_layout_v<hash>: the program must reference it, and the hash is also written into ProgramInfo; linking fails when the layout is broken
    const names = execFileSync(llvmBin('llvm-nm'), ['--defined-only', '--extern-only', archive], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    const layout = names.match(/lith_layout_v([0-9a-f]{16})/);
    assert.ok(layout, 'no lith_layout_v<hash> in liblith.a');
    const source = readFileSync(new URL('./hello.ll.in', import.meta.url), 'utf8')
      .replaceAll('@LAYOUT_SYMBOL@', layout[0])
      .replaceAll('@LAYOUT_HASH@', BigInt(`0x${layout[1]}`).toString());

    const llvm = Llvm.open(findLibLlvm());
    const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: CPU, features: '', level: 2 });
    const module = llvm.parse(Buffer.from(source), 'hello.ll');
    module.verify();
    module.setTarget(machine);
    module.runPasses('default<O2>', machine);
    const object = join(work, 'hello.o');
    writeFileSync(object, module.emitObject(machine));
    module.dispose();
    machine.dispose();
    llvm.close();

    const clang = llvmBin('clang');
    const allocator = join(work, 'lithalloc.o');
    compileAllocator(clang, join(root, 'crates/lith-runtime/allocator/system.c'), allocator);
    const program = join(work, 'hello');
    execFileSync(clang, ['-fuse-ld=lld', object, allocator, archive, '-o', program, ...SYSTEM_LIBS], { stdio: 'inherit' });

    const run = spawnSync(program, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, `exit ${run.status}\n${run.stderr}`);
    assert.equal(run.stdout, 'hello, lith!\n');
  });
});
