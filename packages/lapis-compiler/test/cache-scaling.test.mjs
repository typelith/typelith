// Deterministic counter, scaling and cache-invalidation tests for the macro caches:
// 1. MacroValidator project-level cache (Theme + StyleRegistry + shared IconRegistry) with input recording;
// 2. emitModuleCandidates single-pass TIR scan per module segment (moduleKey dedupe across dynamic class / cls / variants / <Icon>);
// 3. createResolver upward directory probe and package.json memoization across deep source trees.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { macro } from "./support/macro.mjs";
import { createResolver } from "../dist/lapis-compiler/src/macro/resolve.js";
import { lapis, T } from "./support/lapis-segment.mjs";

test("the macro caches: MacroValidator caches Theme, StyleRegistry and IconRegistry across modules while recording inputs and invalidating on edits", () => {
  let themeReadTextCalls = 0;
  let lucideReadCalls = 0;
  const origReadFileSync = fs.readFileSync;
  fs.readFileSync = function (p, ...rest) {
    if (typeof p === "string" && p.endsWith("lucide.txt")) lucideReadCalls++;
    return origReadFileSync.call(this, p, ...rest);
  };
  syncBuiltinESMExports();

  const dir = "/virtual/cache-project";
  const files = new Map([
    [`${dir}/package.json`, JSON.stringify({ name: "cache-project" })],
    [`${dir}/lith.theme.ts`, `export default {
      colors: { brandx: { macos: "#4f46e5", ios: "#ef4444", default: "#4f46e5" } },
      spacing: { panel: 24 }
    };`],
  ]);
  const readPathsByModule = new Map();
  let currentMod = "";
  const makeProject = (targetOs = "macos") => ({
    dir,
    dev: true,
    targetOs,
    locales: ["en"],
    readText(p) {
      themeReadTextCalls++;
      let set = readPathsByModule.get(currentMod);
      if (set === undefined) {
        set = [];
        readPathsByModule.set(currentMod, set);
      }
      set.push(p);
      return files.get(p);
    },
    readAsset() {
      return undefined;
    },
  });

  const project = makeProject("macos");
  const MODULES = 10;
  const SITES_PER_MOD = 20;
  try {
    for (let m = 0; m < MODULES; m++) {
      currentMod = `app:src/mod${m}.tsx`;
      const seg = lapis(currentMod);
      for (let s = 0; s < SITES_PER_MOD; s++) {
        const icon = seg.jsx("@lapisui/core:src/dom/elements.ts#Icon", { name: seg.str("star") });
        assert.deepEqual(seg.run(macro, icon, { project }).diagnostics, []);
        const view = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("flex items-center p-4 bg-brandx w-panel") });
        assert.deepEqual(seg.run(macro, view, { project }).diagnostics, []);
      }
      // Every module still records package.json + lith.theme.ts once for L2 HIR dependency tracking,
      // and never re-reads on the remaining 39 macro sites of that module (was 160 reads/module, 1600 total).
      assert.deepEqual(readPathsByModule.get(currentMod), [`${dir}/package.json`, `${dir}/lith.theme.ts`]);
    }
  } finally {
    fs.readFileSync = origReadFileSync;
    syncBuiltinESMExports();
  }

  assert.equal(themeReadTextCalls, MODULES * 2, "2 distinct theme probes per module across 400 macro calls (was 1600)");
  assert.ok(lucideReadCalls <= 1, `lucide.txt loaded at most once across 200 <Icon> sites (got ${lucideReadCalls})`);

  // Theme edit invalidation: removing brandx immediately rejects bg-brandx on the next module
  files.set(`${dir}/lith.theme.ts`, `export default { colors: {} };`);
  currentMod = "app:src/after-edit.tsx";
  {
    const seg = lapis(currentMod);
    const view = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("bg-brandx") });
    assert.equal(seg.run(macro, view, { project }).diagnostics.length, 1);
  }

  // Theme deletion followed by re-creation invalidation
  files.delete(`${dir}/lith.theme.ts`);
  currentMod = "app:src/after-delete.tsx";
  {
    const seg = lapis(currentMod);
    const view = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("bg-brandy") });
    assert.equal(seg.run(macro, view, { project }).diagnostics.length, 1);
  }
  files.set(`${dir}/lith.theme.ts`, `export default { colors: { brandy: "#10b981" } };`);
  currentMod = "app:src/after-recreate.tsx";
  {
    const seg = lapis(currentMod);
    const view = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("bg-brandy") });
    assert.deepEqual(seg.run(macro, view, { project }).diagnostics, []);
  }

  // package.json lith.theme switch invalidation
  files.set(`${dir}/package.json`, JSON.stringify({ name: "cache-project", lith: { theme: "./alt.theme.ts" } }));
  files.set(`${dir}/alt.theme.ts`, `export default { colors: { altbrand: "#f59e0b" } };`);
  currentMod = "app:src/after-pkg-switch.tsx";
  {
    const seg = lapis(currentMod);
    const okView = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("bg-altbrand") });
    assert.deepEqual(seg.run(macro, okView, { project }).diagnostics, []);
    const oldView = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str("bg-brandy") });
    assert.equal(seg.run(macro, oldView, { project }).diagnostics.length, 1);
  }

  // Cross-module / hot-reload attrVariants accumulation never falsely trips MAX_ATTR_VARIANTS (20)
  for (let i = 0; i < 28; i++) {
    const seg = lapis(`app:src/variant-${i}.tsx`);
    const view = seg.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg.str(`data-cache-${i}:p-2`) });
    assert.deepEqual(seg.run(macro, view).diagnostics, []);
  }
});

test("the macro caches: emitModuleCandidates scans a module's TIR once regardless of dynamic site count and re-scans on hot-reload segment rebuild", () => {
  function measureCandidateScans(K) {
    const seg = lapis(`app:src/dyn-${K}.tsx`);
    seg.declare("@lapisui/core:src/styling/variants.ts", { recipeFromJSON: [seg.u, seg.s] });
    const { w, b, s, tt, input, jsx, call, str, object } = seg;
    for (let i = 0; i < 30; i++) {
      w.addRoot(b.exprStmt(str(`flex p-${i % 8} bg-blue-500 text-sm`)));
    }
    const sites = [];
    for (let k = 0; k < K; k++) {
      if (k % 4 === 0) {
        const dyn = input(`clsDyn${k}`, s);
        const site = jsx("@lapisui/core:src/dom/elements.ts#View", { class: dyn });
        w.addRoot(b.exprStmt(site));
        sites.push(site);
      } else if (k % 4 === 1) {
        const dyn = input(`clsCall${k}`, s);
        const site = call("@lapisui/core:src/styling/class.ts#cls", s, [dyn]);
        w.addRoot(b.exprStmt(site));
        sites.push(site);
      } else if (k % 4 === 2) {
        const recipe = object({ base: str("p-2") });
        const site = call("@lapisui/core:src/styling/variants.ts#variants", seg.u, [recipe]);
        w.addRoot(b.exprStmt(site));
        sites.push(site);
      } else {
        const iconUnion = tt.internUnion([tt.internLitString("star"), tt.internLitString("check")]);
        const dynIcon = b.call(iconUnion, input(`iconFn${k}`, seg.fn(iconUnion)), []);
        const site = jsx("@lapisui/core:src/dom/elements.ts#Icon", { name: dynIcon });
        w.addRoot(b.exprStmt(site));
        sites.push(site);
      }
    }
    // The first element of a module also checks and prepares what the module declares, once; that is not counted here.
    const shared = new Map(), first = jsx("@lapisui/core:src/dom/elements.ts#View", {});
    w.addRoot(b.exprStmt(first));
    macro(T.createTirMacroCtx({ work: w, site: first, shared, expansionId: 1000, resolver: seg.resolver }));
    let rootsCalls = 0;
    let forEachChildCalls = 0;
    let expId = 0;
    for (const site of sites) {
      const ctx = T.createTirMacroCtx({
        work: w,
        site,
        shared,
        expansionId: ++expId,
        resolver: seg.resolver,
        project: { dir: "", dev: true, locales: ["en"], readText: () => undefined, readAsset: () => undefined },
      });
      const origRoots = ctx.reader.roots.bind(ctx.reader);
      const origForEach = ctx.reader.forEachChild.bind(ctx.reader);
      const wrappedReader = Object.create(ctx.reader, {
        roots: { value() { rootsCalls++; return origRoots(); } },
        forEachChild: { value(id, cb) { forEachChildCalls++; return origForEach(id, cb); } },
      });
      macro({ ...ctx, reader: wrappedReader });
      assert.deepEqual(ctx.diagnostics, []);
    }
    const cands = w.collections().filter(c => c.key === `cands:${w.moduleKey}`);
    return { rootsCalls, forEachChildCalls, candsCount: cands.length };
  }

  const k4 = measureCandidateScans(4);
  const k32 = measureCandidateScans(32);
  assert.equal(k4.rootsCalls, 1, "4 dynamic sites in one module scan roots once (was 4)");
  assert.equal(k32.rootsCalls, 1, "32 dynamic sites in one module scan roots once (was 32)");
  assert.equal(k4.candsCount, 1);
  assert.equal(k32.candsCount, 1);
  // Before dedupe, K=32 visited 9844 nodes vs 245 at K=4 (40.18x superlinear/quadratic growth, ~159 visits/root);
  // with single-pass dedupe, visits equal 30 + 5*K (50 at K=4, 190 at K=32: 3.80x for 8x more sites, ~3.1 visits/root).
  assert.ok(k32.forEachChildCalls <= k4.forEachChildCalls * 5, `no quadratic TIR rescan: k4=${k4.forEachChildCalls}, k32=${k32.forEachChildCalls}`);
  assert.ok(k32.forEachChildCalls / (30 + 32) <= 4, `O(1) visits per root node: ${k32.forEachChildCalls / 62}`);

  // Hot-reload safety: a rebuilt WorkSeg with the SAME moduleKey re-scans and picks up newly added candidate tokens
  const sameKey = "app:src/hot-card.tsx";
  const seg1 = lapis(sameKey);
  seg1.w.addRoot(seg1.b.exprStmt(seg1.str("bg-red-500")));
  assert.deepEqual(seg1.run(macro, seg1.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg1.input("c1", seg1.s) })).diagnostics, []);
  const words1 = JSON.parse(seg1.w.collections().find(c => c.key === `cands:${sameKey}`).payload).words;
  assert.ok(words1.includes("bg-red-500") && !words1.includes("bg-emerald-600"));

  const seg2 = lapis(sameKey);
  seg2.w.addRoot(seg2.b.exprStmt(seg2.str("bg-emerald-600")));
  assert.deepEqual(seg2.run(macro, seg2.jsx("@lapisui/core:src/dom/elements.ts#View", { class: seg2.input("c2", seg2.s) })).diagnostics, []);
  const words2 = JSON.parse(seg2.w.collections().find(c => c.key === `cands:${sameKey}`).payload).words;
  assert.ok(words2.includes("bg-emerald-600"), "rebuilt WorkSeg with identical moduleKey must re-scan");
});

test("the macro caches: createResolver caches upward directory package probes and package.json reads across deep source trees", () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "cache-resolve-test-"));
  const origExists = fs.existsSync;
  const origRead = fs.readFileSync;
  let existsSyncCalls = 0;
  let pkgJsonReads = 0;
  try {
    const pkgDir = path.join(tmpBase, "workspace/node_modules/demo-ui");
    const scopedDir = path.join(tmpBase, "workspace/node_modules/@demo/icons");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.mkdirSync(scopedDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({
      name: "demo-ui",
      exports: {
        ".": { typelith: "./index.ts", import: "./index.ts" },
        "./jsx-runtime": { typelith: "./jsx.ts", import: "./jsx.ts" },
      },
    }));
    fs.writeFileSync(path.join(pkgDir, "index.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(pkgDir, "jsx.ts"), "export const jsx = 1;\n");
    fs.writeFileSync(path.join(scopedDir, "package.json"), JSON.stringify({
      name: "@demo/icons",
      main: "icons.ts",
    }));
    fs.writeFileSync(path.join(scopedDir, "icons.ts"), "export const star = 1;\n");

    const leafFiles = [];
    for (let i = 0; i < 20; i++) {
      const d = path.join(tmpBase, `workspace/packages/app/src/feat-${i}/sub/leaf`);
      fs.mkdirSync(d, { recursive: true });
      const helper = path.join(d, "helper.ts");
      fs.writeFileSync(helper, "export const h = 1;\n");
      leafFiles.push(path.join(d, "Comp.tsx"));
    }

    fs.existsSync = function (p) {
      existsSyncCalls++;
      return origExists.call(this, p);
    };
    fs.readFileSync = function (p, ...rest) {
      if (typeof p === "string" && p.endsWith("package.json")) pkgJsonReads++;
      return origRead.call(this, p, ...rest);
    };
    syncBuiltinESMExports();

    const resolve = createResolver(["typelith", "import"]);
    for (const f of leafFiles) {
      assert.ok(resolve("demo-ui", f)?.endsWith(path.join("demo-ui", "index.ts")));
      assert.ok(resolve("demo-ui/jsx-runtime", f)?.endsWith(path.join("demo-ui", "jsx.ts")));
      assert.ok(resolve("@demo/icons", f)?.endsWith(path.join("@demo", "icons", "icons.ts")));
      assert.equal(resolve("uninstalled-cache-pkg", f), undefined);
      assert.ok(resolve("./helper", f)?.endsWith("helper.ts"));
    }
  } finally {
    fs.existsSync = origExists;
    fs.readFileSync = origRead;
    syncBuiltinESMExports();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  assert.equal(pkgJsonReads, 2, "each installed package.json is read once across all 20 directories (was 60)");
  assert.ok(existsSyncCalls <= 220, `shared ancestors are never re-probed (got ${existsSyncCalls}, was >700)`);
});
