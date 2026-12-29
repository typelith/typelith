import assert from "node:assert/strict";
import { mkdtempDisposableSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LITH_NODE_MODULES } from "../corpus/shims.mjs";
import "../../packages/host-node/src/ts-loader.mjs";

test("reference shims include every public Node module", () => {
  const files = readdirSync(new URL("../../packages/host-node/src/lith/", import.meta.url));
  assert.deepEqual(LITH_NODE_MODULES, files.filter(f => f.endsWith(".mjs") && !["als.mjs", "unmapped.mjs"].includes(f)).map(f => f.slice(0, -4)).sort());
});

test("driver children inherit the supplied environment", async () => {
  const { createNodeDriverHost } = await import("../../packages/host-node/src/driver-host.mjs");
  const host = createNodeDriverHost({ ...process.env, CHILD_MARKER: "child" });
  const result = host.run(process.execPath, ["-p", "process.env.CHILD_MARKER"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "child");
});

test("Node and Native hosts share identical libLLVM candidate priority order", async t => {
  const { libLlvmNames } = await import("../../packages/compiler/src/driver/project/host-support.ts");
  assert.deepEqual(libLlvmNames("linux"), ["libLLVM-23.so", "libLLVM.so.23.1", "libLLVM.so"]);
  assert.deepEqual(libLlvmNames("darwin"), ["libLLVM.dylib", "libLLVM.23.1.dylib"]);
  assert.deepEqual(libLlvmNames("win32"), ["LLVM-C.dll"]);

  if (process.platform !== "darwin" && process.platform !== "win32") {
    let findLibLlvm;
    try {
      ({ findLibLlvm } = await import("../../packages/host-node/src/libllvm.mjs"));
    } catch (e) {
      if (e?.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw e;
    }
    const { locateLibLlvm } = await import("../../packages/host-native/src/prefix.ts");
    using root = mkdtempDisposableSync(join(tmpdir(), "libllvm-order-"));
    const libDir = join(root.path, "lib");
    const binDir = join(root.path, "bin");
    mkdirSync(libDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    // Place both Linux candidates in the same lib dir; both hosts must select the exact same first candidate.
    const first = join(libDir, "libLLVM-23.so");
    const second = join(libDir, "libLLVM.so.23.1");
    writeFileSync(first, "first");
    writeFileSync(second, "second");
    const oldOverride = process.env.LITH_LIBLLVM;
    t.after(() => { if (oldOverride === undefined) delete process.env.LITH_LIBLLVM; else process.env.LITH_LIBLLVM = oldOverride; });
    delete process.env.LITH_LIBLLVM;
    if (findLibLlvm !== undefined) {
      const nodePicked = findLibLlvm({ LITH_LLVM: binDir });
      assert.equal(nodePicked, first);
    }
    const nativePicked = locateLibLlvm({ root: root.path });
    assert.equal(nativePicked, first);
  }
});

test("init-gate uses a single shared word locking across architectures and releases on error", async () => {
  const { createSharedGateBuffer, gateFrom } = await import("../../packages/llvm/src/init-gate.ts");
  const sab = createSharedGateBuffer();
  const cells = new Int32Array(sab);
  const gateA = gateFrom(sab);
  const gateB = gateFrom(sab);
  let ranX86 = 0, ranArm = 0;
  assert.throws(() => gateA.once("x86_64", () => {
    assert.equal(Atomics.load(cells, 0) & 1, 1, "bit 0 lock must be held across all architectures");
    throw new Error("init failed");
  }), /init failed/);
  assert.equal(Atomics.load(cells, 0), 0, "failed init must release bit 0 for retry");
  gateA.once("x86_64", () => {
    ranX86++;
    assert.equal(Atomics.load(cells, 0) & 1, 1);
  });
  gateB.once("x86_64", () => { ranX86++; });
  gateB.once("aarch64", () => {
    ranArm++;
    assert.equal(Atomics.load(cells, 0) & 1, 1);
  });
  gateA.once("aarch64", () => { ranArm++; });
  assert.equal(ranX86, 1);
  assert.equal(ranArm, 1);
  assert.equal(Atomics.load(cells, 0), 6, "both x86_64 (4) and aarch64 (2) marked ready in single slot 0 with lock (1) cleared");
});

test("inlineReexports handles multi-line export declarations via AST parsing", async () => {
  const { inlineReexports } = await import("../codegen/gen-dts.mjs");
  const { resolve: resolvePath } = await import("node:path");
  using outDir = mkdtempDisposableSync(join(tmpdir(), "gen-dts-inline-"));
  const stdRoot = resolvePath(new URL("../../packages/std", import.meta.url).pathname);
  const implFile = join(stdRoot, "src/lith/sample.ts");
  mkdirSync(join(outDir.path, "src"), { recursive: true });
  writeFileSync(
    join(outDir.path, "src/internal-helper.d.ts"),
    [
      "export declare function alpha(x: number): string;",
      "export declare const betaImpl: number;",
      "export interface Gamma { readonly ok: boolean; }",
      "",
    ].join("\n"),
  );
  const multilineDts = [
    "export declare const keepMe: boolean;",
    "export {",
    "  alpha,",
    "  betaImpl as beta,",
    "  type Gamma,",
    '} from "../internal-helper.js";',
    "export declare function tail(): void;",
    "",
  ].join("\n");
  const inlined = inlineReexports(multilineDts, implFile, outDir.path, new Map());
  assert.match(inlined, /export declare function alpha\(x: number\): string;/);
  assert.match(inlined, /export declare const beta: number;/);
  assert.match(inlined, /export interface Gamma \{ readonly ok: boolean; \}/);
  assert.doesNotMatch(inlined, /internal-helper/);
  assert.match(inlined, /export declare function tail\(\): void;/);
});
