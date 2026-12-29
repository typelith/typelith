import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileSource } from './support/front-end.mjs';
import { compileDevObjects } from '../src/driver/pipeline.ts';
import { link } from '../src/driver/toolchain/link.ts';
import { buildDev } from './support/build-dev.mjs';
import { releaseLowering } from '../src/mir/pipeline/release-pipeline.ts';
import { factoryArchive } from './support/factory-archive.mjs';
import { readLiblithManifest, resolveToolchain } from '../src/driver/project/prefix.ts';
import { createNodeDriverHost } from '../../host-node/src/driver-host.mjs';
import { openLlvm } from '../../host-node/src/libllvm.mjs';
import { compileAllocator } from '../../host-node/src/allocator.mjs';

const HOT = /::(?:hot|hot_hook|hot_receiver|jit_exec)::|lith_hot|lith_fslot|lithrt_set_idle_hook|lith_cg_(?:call_member|set_property)|lith_members\.|\$g[0-9]+$/;
/**
 * The symbols of `nm -C` that only the hot path has. The compiler keeps one body for functions of the same code, under all their
 * names: one that also has a name outside the hot path is not code of the hot path.
 */
function hotSymbols(nm) {
  const lines = nm.split('\n').filter(Boolean), at = line => line.split(' ')[0];
  const shared = new Set(lines.filter(line => /^[0-9a-f]+ [tTwW] /.test(line) && !HOT.test(line)).map(at));
  return lines.filter(line => HOT.test(line) && !shared.has(at(line)));
}

test('a hot symbol counts unless the same code has another name', () => {
  const grow = type => `00000000000dfb14 T <alloc::raw_vec::RawVec<${type}>>::grow_one`;
  const hot = '(usize, &lith_core::jit_exec::Segment)', own = '00000000000dfc00 T <lith_core::jit_exec::CodeArena>::commit';
  assert.deepEqual(hotSymbols([grow(hot), grow('(u64, u64)'), own].join('\n')), [own]);
  assert.deepEqual(hotSymbols([grow(hot), own].join('\n')), [grow(hot), own]);
  assert.deepEqual(hotSymbols(`${grow(hot)}\n00000000000dfb14 d some.data`), [grow(hot)]);
  const undefinedHot = '                 U lith_hot_idle';
  assert.deepEqual(hotSymbols(`${undefinedHot}\n                 w __cxa_finalize`), [undefinedHot]);
});

test('factory archive enables hot in dev and strips every hot symbol in release', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const archive = factoryArchive();
  const manifest = readLiblithManifest(readFileSync(archive));
  assert.equal(manifest.hot, true, 'factory default/liblith.a must declare hot capability');
  const work = mkdtempSync(join(tmpdir(), 'lith-hot-strip-'));
  const llvm = openLlvm();
  try {
    const clangBin = process.env.LITH_LLVM ?? (process.env.LITH_HOME ? join(process.env.LITH_HOME, 'bin') : undefined);
    const clang = clangBin ? join(clangBin, 'clang') : 'clang';
    const allocator = join(work, 'allocator.o');
    compileAllocator(clang, join(root, 'crates/lith-runtime/allocator/system.c'), allocator);
    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: archive, allocator, linker: clang });
    const frontend = await compileSource('console.log(42);', { stdClosure: true });
    const output = join(work, 'release');
    await buildDev({ frontend, host, llvm, toolchain, manifest,
      lowerMir: releaseLowering(), llvmLevel: 2, workDir: join(work, 'units'), output });
    assert.equal(execFileSync(output, { encoding: 'utf8' }), '42\n');
    assert.deepEqual(hotSymbols(execFileSync('nm', ['-C', output], { encoding: 'utf8', maxBuffer: 64 << 20 })), []);
    const dev = await compileDevObjects({ frontend, host, llvm, toolchain, manifest, workDir: join(work, 'dev') });
    const devOutput = join(work, 'dev-app');
    await link(host, toolchain, dev.objects, devOutput, manifest.links);
    assert.equal(execFileSync(devOutput, { encoding: 'utf8' }), '42\n');
    const devSymbols = execFileSync('nm', ['-C', devOutput], { encoding: 'utf8', maxBuffer: 64 << 20 });
    assert.match(devSymbols, /\blith_hot_idle\b/, 'dev executable must link real lith_hot_idle from factory liblith.a');
  } finally { llvm.close(); rmSync(work, { recursive: true, force: true }); }
});
