// Count actual driver operations, using fresh projects and a private Tier0.
// No links or executable programs. Cold counts also validate instrumentation.
import "../../../packages/host-node/src/ts-loader.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { admit } from "../../lib/joblock.mjs";
import { compileProgram } from "../../corpus/frontend.mjs";
import { locateTools } from "../../corpus/toolchain.mjs";
import { nativeLith } from "../../lib/native-lith.mjs";
import { compileAllocator } from "../../../packages/host-node/src/allocator.mjs";
import { createNodeDriverHost } from "../../../packages/host-node/src/driver-host.mjs";
import { nodeCacheInputs } from "../../../packages/host-node/src/cache-inputs.mjs";
import { Llvm } from "../../../packages/llvm/src/index.ts";
import { sym } from "../../../packages/compiler/src/emit/ir/m5-mangle.ts";
import { cacheVersions } from "../../../packages/compiler/src/driver/cache/keys.ts";
import { Tier0FrontendCacheStore, sessionOptionsFingerprint, withTier0Versions } from "../../../packages/compiler/src/driver/cache/frontend-store.ts";
import { openTier0 } from "../../../packages/compiler/src/driver/cache/store.ts";
import { ENTRY_PROJECT_DESCRIBE } from "../../../packages/compiler/src/driver/project/entry-project.ts";
import { compileDevObjects, llvmLevelForMode, nativeReachability } from "../../../packages/compiler/src/driver/pipeline.ts";
import { readLiblithManifest, resolveToolchain } from "../../../packages/compiler/src/driver/project/prefix.ts";
import { createDriverTaskHandler } from "../../../packages/compiler/src/driver/workers/worker-tasks.ts";
import { releaseLowering } from "../../../packages/compiler/src/mir/pipeline/release-pipeline.ts";

admit({ workers: 1, threads: 1 });
const root = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "lith-ops-"));
const stdRoot = join(root, "packages/std"), profiler = new Session();
const host = createNodeDriverHost();
const store = openTier0(host, join(scratch, "cache"));
assert.equal(store.verify, false, "VERIFY recomputes hits");
let llvm, handler;
try {
  const tools = locateTools(root);
  if (tools.missing.length) throw new Error(tools.missing.join("; "));
  const { libllvm, liblith } = tools;
  const allocator = join(scratch, "lithalloc.o");
  compileAllocator(tools.clang, tools.allocatorSource, allocator);
  llvm = Llvm.open(libllvm);
  const manifest = readLiblithManifest(readFileSync(liblith));
  const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith, allocator, linker: tools.clang });
  const options = { stdClosure: true, nativeReachability: nativeReachability(manifest.nativeFns) };
  const versions = cacheVersions(nodeCacheInputs({ checker: nativeLith({ checkerOnly: true }), libllvm, stdRoot,
    options: sessionOptionsFingerprint(options, ENTRY_PROJECT_DESCRIBE) }));
  const objCache = { store, cacheDir: join(scratch, "cache"), objVersion: versions.obj };
  const parse = llvm.parse.bind(llvm);
  const links = new Map();
  llvm.parse = (data, name, bitcode) => {
    const mod = parse(data, name, bitcode);
    if (!bitcode) {
      links.set(name, 0);
      const link = mod.link.bind(mod);
      mod.link = (...args) => {
        links.set(name, links.get(name) + 1);
        return link(...args);
      };
    }
    return mod;
  };
  // Dispatch real module tasks synchronously so V8 counts worker functions
  // in this isolate, including any hot builds that bypass lowering entirely.
  handler = createDriverTaskHandler({ host, openLlvm: () => Llvm.open(libllvm) });
  let batch = 0;
  const pool = { capacity: 1, newBatchId: () => String(++batch), run: async task => handler.handle(task) };
  profiler.connect();
  await profiler.post("Profiler.enable");
  await profiler.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  async function build(id, program, release, folder = "tools/bench/ratchet") {
    const dir = join(scratch, id);
    mkdirSync(dir);
    const file = join(root, folder, program + ".ts");
    // A front end that hangs must not hang the measurement.
    const limit = setTimeout(() => { console.error(`${id}: the front end ran past 120 s`); process.exit(1); }, 120000);
    const fe = await compileProgram({ file, dir, stdRoot,
      options: withTier0Versions(options, versions), cache: new Tier0FrontendCacheStore(store, versions.describe) });
    clearTimeout(limit);
    if (!fe.out) throw fe.crash ?? Error(JSON.stringify(fe.rejected));
    links.clear();
    const delta = store.snapshot();
    await profiler.post("Profiler.takePreciseCoverage");
    const { units } = await compileDevObjects({ frontend: fe.out, host, llvm, toolchain, manifest,
      workDir: dir, objCache, pool: release ? undefined : pool, lowerMir: release ? releaseLowering() : undefined, llvmLevel: llvmLevelForMode(release) });
    const { result } = await profiler.post("Profiler.takePreciseCoverage");
    const calls = (url, name) => result.filter(s => s.url === url)
      .flatMap(s => s.functions).filter(f => f.functionName === name).reduce((n, f) => n + f.ranges[0].count, 0);
    const m1 = calls(import.meta.resolve("../../../packages/compiler/src/mir/pipeline/dev-pipeline.ts"), "lowerModuleMir1");
    const m5 = calls(import.meta.resolve("../../../packages/compiler/src/emit/runtime/m5-program-units.ts"), "emitModuleUnit");
    const std = new Set(fe.out.std.modules.map(sym.moduleUnit));
    const stdUnits = units.filter(u => std.has(u.name));
    // In serial codegen each L6 miss parses its .ll once. Cross-check against Tier0 itself.
    const hits = us => us.filter(u => !links.has(u.name + ".ll")).length;
    const obj = delta().stats.obj;
    if (release) assert.equal(hits(units), obj.hits);
    assert.ok(stdUnits.length > 0);
    const counts = { m1, m5, objMisses: obj.misses, stdHits: release ? hits(stdUnits) : undefined, stdUnits: stdUnits.length,
      bitcodePerUnit: Object.fromEntries(links) };
    console.log(JSON.stringify({ id, ...counts }));
    return counts;
  }
  const cold = await build("cold", "array-fill", false);
  const hot = await build("hot", "array-fill", false);
  const release = await build("release", "array-fill", true);
  const cross = await build("cross", "shape16-read", true);
  assert.ok(cold.m1 > 0 && cold.m5 > 0 && hot.objMisses === 0);
  // The default archive has one runtime member. crc32 adds the native
  // compression member, so eager and per-unit selection are distinguishable.
  const mixed = await build("mixed", "lith-compress-system", true, "tests/trace/own");
  const active = Object.values(mixed.bitcodePerUnit).filter(n => n > 0);
  assert.ok(Object.values(release.bitcodePerUnit).some(n => n > 0), "probe did not link bitcode");
  assert.ok(active.some(n => n >= 2), "expected both runtime and crc32 bitcode");
  // The eager implementation links the same entire set into every active unit.
  assert.deepEqual({
    perUnitSelection: Math.min(...active) < Math.max(...active),
    hotM1: hot.m1, hotM5: hot.m5, crossStdMisses: cross.stdUnits - cross.stdHits,
  }, { perUnitSelection: true, hotM1: 0, hotM5: 0, crossStdMisses: 0 });
} finally {
  profiler.disconnect();
  handler?.dispose();
  llvm?.close();
  rmSync(scratch, { recursive: true, force: true });
}
