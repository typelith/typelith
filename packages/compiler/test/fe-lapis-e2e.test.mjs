import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// Live end-to-end checks of JSX and the Lapis macros:
// 1. Cross-module & structural-interface @tracked accessor + @cached + @batched
//    (real packages/lapis/src/signals/* + real packages/lapis-compiler lith-macro -> the checker -> t2-macro -> HIR -> LLVM -> NATIVE EXECUTION).
//    Module reader.ts does NOT import lapis at all; reads via store.count, (store as { count: number }).count,
//    store?.count, store["count"], dynamic store[k], and mutates store.count += 5 inside effect(...)!
// 2. Live JSX (<View class="p-4">, <Text>, <>...</>) + @tracked/@cached/@batched + cls(...) + styleOf(...) +
//    derive(...) + compositorFn(...) + @lapisui/core:$finalize prelude via real packages/lapis-compiler lith-macro
//    (the checker -> t2-macro -> tv-verify-tir -> t3..t6 -> gatherCollections -> finalize -> HIR -> NATIVE EXECUTION).
// 3. Live @typelith/i18n t`...` + plural + <Trans> + JSX together with packages/lapis-compiler in a SINGLE pass,
//    producing BOTH @lapisui/core:$finalize and @typelith/i18n:$finalize prelude modules (HIR -> NATIVE EXECUTION).

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { e2eProfile, writePureLapisRuntime, writeRealI18nPackage } from "../../../tools/lib/lapis-fixture.mjs";
import {
  InMemoryFrontendCacheStore,
  InlineSerialWorkerPool,
  NoopMacroRunner,
  createFrontendSession,
} from "../src/fe/index.ts";
import { InProcessMacroExpander } from "../src/fe/macro-worker.ts";
import { nativeReachability } from "../src/driver/pipeline.ts";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { intlDataProvider } from "../src/driver/project/intl-data.ts";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { asNodeId, makeModuleKey } from "../src/hir/ids.ts";
import { TK_DECORATOR, TK_JSX_ATTR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD } from "../src/hir/schema.ts";
import { verifyHirSeg } from "../src/hir/verify/verify.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { loadNodeTypedMacro } from "../../host-node/src/typed-macro.mjs";
import { buildDev } from "./support/build-dev.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";
import { createTypedMacroRunner } from "./support/typed-macro-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const STD_ROOT = resolve(HERE, "../../std");
const LAPIS_SRC = resolve(LITH, "packages/lapis/src");
const LAPIS_I18N_SRC = resolve(LITH, "packages/i18n/src");
const LAPIS_COMPILER_ENTRY = resolve(LITH, "packages/lapis-compiler/src/lith-macro.ts");
const LAPIS_STYLE_FIELDS = resolve(LITH, "packages/lapis-compiler/src/generated/style-fields.ts");
const LAPIS_COMPILER_PKG = JSON.parse(readFileSync(resolve(LITH, "packages/lapis-compiler/package.json"), "utf8"));
const LAPIS_I18N_PKG = JSON.parse(readFileSync(resolve(LITH, "packages/i18n/package.json"), "utf8"));
const e2eTools = locateTools(LITH);

async function loadRealMacros() {
  if (!existsSync(LAPIS_STYLE_FIELDS)) {
    const { generateStyleFields } = await import("../../../tools/lapis/gen-style-fields.mjs");
    await generateStyleFields();
  }
  // Through the Node host's own typed-macro loader (what `lith build` uses), not a bare import(): the macro packages use the
  // repo's `./x.js` specifiers and `#sys` imports under the `lith-node` condition, which only the loader hook resolves.
  const lapisMod = await loadNodeTypedMacro(LAPIS_COMPILER_ENTRY);
  const i18nMod = await loadNodeTypedMacro(resolve(LAPIS_I18N_SRC, "lith-macro.ts"));
  return { lapisMod, i18nMod };
}

function makeCombinedRunner(lapisMod, i18nMod) {
  const handlers = {};
  for (const key of [
    ...LAPIS_COMPILER_PKG.lith.macro.triggers,
    ...LAPIS_COMPILER_PKG.lith.macro.decorators,
    ...LAPIS_COMPILER_PKG.lith.macro.imports,
  ]) {
    handlers[key] = lapisMod.macro;
  }
  if (i18nMod !== undefined) {
    for (const key of LAPIS_I18N_PKG.lith.macro.triggers) {
      handlers[key] = i18nMod.macro;
    }
  }
  return createTypedMacroRunner(handlers);
}

function assertNoUnexpandedMacroNodes(hirModules) {
  for (const [mod, seg] of hirModules) {
    const v = verifyHirSeg(seg);
    assert.equal(v.ok, true, `verifyHirSeg failed for ${mod}: ${JSON.stringify(v.diagnostics)}`);
    for (let id = 1; id < seg.nodeCount; id++) {
      const k = seg.kindOf(asNodeId(id));
      assert.ok(
        k !== TK_JSX_ELEM && k !== TK_JSX_FRAG && k !== TK_JSX_ATTR && k !== TK_JSX_SPREAD && k !== TK_DECORATOR,
        `Unexpanded macro node kind ${k} remained in HIR of ${mod}`,
      );
    }
  }
}

describe("Live E2E (real checker + real lapis-compiler & @typelith/i18n macros + native execution)", () => {
  let work;
  let llvm;
  let manifest;
  let reachability;
  let allocator;
  let objCache;
  let macrosLoaded;

  before(async () => {
    work = mkdtempSync(join(tmpdir(), "lith-lp3-e2e-"));
    macrosLoaded = await loadRealMacros();
    if (e2eTools.missing.length === 0) {
      objCache = openObjCache(createNodeDriverHost(), join(work, "tier0"), createHash("sha256").update(`lp3-e2e ${e2eTools.libllvm}`).digest("hex"));
      ({ llvm, manifest, allocator } = openNativeTools(LITH, e2eTools, work));
      reachability = nativeReachability(manifest.nativeFns);
    }
  });

  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  async function buildAndRunNative(fe, name, entryFile) {
    assert.equal(e2eTools.missing.length, 0, `Missing native tools: ${e2eTools.missing.join("; ")}`);
    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: e2eTools.liblith, allocator, linker: e2eTools.clang });
    const exe = join(work, name);
    let intlData;
    if (entryFile !== undefined) {
      intlData = intlDataProvider(host, join(work, "intl-cache"), entryFile);
    }
    await buildDev({ frontend: fe, host, llvm, toolchain, manifest, objCache, workDir: join(work, `units-${name}`), output: exe, intlData });
    const run = spawnSync(exe, [], { encoding: "utf8" });
    assert.equal(run.status, 0, `${name} binary failed (${run.status}):\n${run.stderr}`);
    return run.stdout;
  }

  it("1. Cross-Module & Structural-Interface @tracked accessor + @cached + @batched (LIVE native execution)", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-lp3-d63-"));
    const proj = realpathSync(tmp.path);
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", type: "module", lith: { locales: ["en", "zh"] } }));
    writeFileSync(join(proj, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG,
      compilerOptions: {
        moduleDetection: "force",
        customConditions: ["typelith", "lith"],
        lib: ["esnext", "lith.web"],
        paths: {
          "@lapisui/core/signals": [join(LAPIS_SRC, "signals/index.ts")],
        },
      },
      files: ["store.ts", "reader.ts", "main.ts"],
    }));

    // store.ts imports ONLY @tracked/@cached/@batched from the real @lapisui/core/signals (packages/lapis/src/signals/tracked.ts)
    writeFileSync(join(proj, "store.ts"), `
import { tracked, cached, batched } from "@lapisui/core/signals";

export class Store {
  @tracked accessor count: number = 10;
  @tracked accessor initial: number;
  @tracked({ equals: tracked.shallowEqual }) accessor pair: readonly [number, number] = [1, 2];
  @cached get doubled(): number { return this.count * 2; }
  @cached({ equals: tracked.shallowEqual }) get summary(): readonly number[] { return [this.pair[0], this.pair[1]]; }
  constructor(initial: number = 7) { this.initial = initial; }
  @batched bump(): void { this.count += 1; }
  @batched bumpTwice(delta: number): number {
    this.count += delta;
    this.count += 1;
    return this.count;
  }
}
`);

    // reader.ts does NOT import lapis at all!
    writeFileSync(join(proj, "reader.ts"), `
import { Store } from "./store.js";

export interface CountBox {
  count: number;
}

export function readDirect(s: Store): number { return s.count; }
export function readInterface(x: CountBox): number { return x.count; }
export function readOptional(s: Store | undefined): number | undefined { return s?.count; }
export function readBracket(s: Store): number { return s["count"]; }
export function readDynamic(s: Store, k: "count"): number { return s[k]; }
export function mutateAdd(s: Store, delta: number): void { s.count += delta; }
export function mutateInterface(x: CountBox, delta: number): void { x.count += delta; }
`);

    writeFileSync(join(proj, "main.ts"), `
import { effect } from "@lapisui/core/signals";
import { Store } from "./store.js";
import {
  readDirect,
  readInterface,
  readOptional,
  readBracket,
  readDynamic,
  mutateAdd,
  mutateInterface,
} from "./reader.js";

const store = new Store();
const k: "count" = "count";
let runs = 0;
const log: string[] = [];

const eff = effect(() => {
  runs += 1;
  const a = readDirect(store);
  const b = readInterface(store as { count: number });
  const c = readOptional(store);
  const d = readBracket(store);
  const e = readDynamic(store, k);
  const dbl = store.doubled;
  log.push(\`run=\${runs}: \${a},\${b},\${c},\${d},\${e},doubled=\${dbl}\`);
});

// Mutate via reader.ts (no lapis import!) — must fire effect & update every read form!
mutateAdd(store, 5);
// Mutate via structural interface — must fire effect & update every read form!
mutateInterface(store as { count: number }, 3);
// Mutate via @batched single write
store.bump();
// Mutate via @batched multi-write — must coalesce into ONE single effect rerun!
const ret = store.bumpTwice(10);

eff.dispose();

let pairRuns = 0;
const effPair = effect(() => { void store.summary; pairRuns += 1; });
store.pair = [1, 2]; // shallow-equal: must NOT rerun!
store.pair = [1, 3]; // changed: must rerun once!
effPair.dispose();

for (const line of log) console.log(line);
console.log("ret:", ret);
console.log("initial:", store.initial, "pairRuns:", pairRuns);
console.log("keys:", Object.keys(store).join(","));
console.log("hasStorage:", "count$storage" in store, "doubled$storage" in store);
console.log("noneOpt:", readOptional(undefined));
`);

    const { lapisMod } = macrosLoaded;
    const runner = makeCombinedRunner(lapisMod, undefined);
    const checker = openChecker(proj);
    const session = createFrontendSession(
      { tsconfigPath: join(proj, "tsconfig.json"), stdRoot: STD_ROOT },
      {
        fs: createNodeReadonlyFs(),
        checker,
        cache: new InMemoryFrontendCacheStore(),
        workers: new InlineSerialWorkerPool(),
        macros: runner,
      },
      {
        stdClosure: true,
        nativeReachability: reachability,
        macroDecorators: LAPIS_COMPILER_PKG.lith.macro.decorators,
        macroRegistry: runner.registeredMacros(),
      },
    );
    let fe;
    try {
      fe = await session.compile();
    } finally {
      await session.dispose();
    }
    assert.equal(fe.ok, true, `Frontend failed: ${JSON.stringify(fe.ok ? [] : fe.diagnostics)}`);
    assertNoUnexpandedMacroNodes(fe.hirModules);

    if (e2eTools.missing.length === 0) {
      // @lapisui/core/signals reaches Intl in dev units too: build with the data provider a real `lith build` has.
      const stdout = await buildAndRunNative(fe, "lp3-d63-2-tracked", join(proj, "main.ts"));
      assert.equal(
        stdout,
        [
          "run=1: 10,10,10,10,10,doubled=20",
          "run=2: 15,15,15,15,15,doubled=30",
          "run=3: 18,18,18,18,18,doubled=36",
          "run=4: 19,19,19,19,19,doubled=38",
          "run=5: 30,30,30,30,30,doubled=60",
          "ret: 30",
          "initial: 7 pairRuns: 2",
          "keys: ",
          "hasStorage: false false",
          "noneOpt: undefined",
          "",
        ].join("\n"),
      );
    }
  });

  it("2. Live JSX + @tracked/@cached/@batched + cls / styleOf / derive / compositorFn + @lapisui/core:$finalize prelude", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-lp3-jsx-"));
    const proj = realpathSync(tmp.path);
    const lapisDir = writePureLapisRuntime(proj, e2eProfile);
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", type: "module", lith: { locales: ["en", "zh"] } }));
    writeFileSync(join(proj, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG,
      compilerOptions: {
        moduleDetection: "force",
        jsx: "react-jsx",
        jsxImportSource: "@lapisui/core",
        lib: ["esnext", "lith.web"],
        paths: {
          "@lapisui/core": [join(lapisDir, "src/index.ts")],
          "@lapisui/core/jsx-runtime": [join(lapisDir, "src/jsx-runtime.ts")],
          "@lapisui/core/signals": [join(lapisDir, "src/signals/index.ts")],
          "@lapisui/core/native-test": [join(lapisDir, "src/host/native/session.ts")],
        },
      },
      files: ["main.tsx"],
    }));

    writeFileSync(join(proj, "main.tsx"), `
import { View, Text, cls, styleOf, domState, motionValue, derive, compositorFn } from "@lapisui/core";
import type { JsxNode } from "@lapisui/core";
import { tracked, cached, batched } from "@lapisui/core/signals";

class Counter {
  @tracked accessor count: number = 3;
  @cached get tripled(): number { return this.count * 3; }
  @batched inc(): void { this.count += 1; }
}

const c = new Counter();
const tree = (
  <View class="p-4">
    <Text class="text-sm">Count: {c.tripled}</Text>
    <>
      <Text>frag-child</Text>
    </>
  </View>
) as JsxNode;

const dynCls = cls("p-4", "flex");
const p4Id = styleOf("p-4");
const mv = motionValue(5);
const derived = derive([mv], (x: number) => x * 2 + 1);
const cfn = compositorFn((x: number) => x + 10);

c.inc();
const props = tree.props as { class: string; children: readonly JsxNode[] };
console.log("tag:", tree.tag, "class:", props.class);
console.log("count:", c.count, "tripled:", c.tripled);
console.log("p4Id>0:", p4Id > 0, "styles>0:", domState.styles.length > 0, "hasLiteral:", domState.literals.has("p-4"));
console.log("dynCls:", Array.isArray(dynCls));
console.log("derive:", derived.irLen > 0, derived.out);
console.log("cfn:", cfn.ir.length > 0, cfn.fn(7));
`);

    const { lapisMod } = macrosLoaded;
    const expander = InProcessMacroExpander.of(
      [{ name: "@lapisui/core", ...LAPIS_COMPILER_PKG.lith.macro, macro: lapisMod.macro, finalize: lapisMod.finalize }],
      new Map([["@lapisui/core", { dev: false }]]),
    );
    const checker = openChecker(proj);
    const session = createFrontendSession(
      { tsconfigPath: join(proj, "tsconfig.json"), stdRoot: STD_ROOT },
      {
        fs: createNodeReadonlyFs(),
        checker,
        cache: new InMemoryFrontendCacheStore(),
        workers: new DriverFrontendPool(undefined, expander),
        macros: new NoopMacroRunner(),
      },
      {
        stdClosure: true,
        nativeReachability: reachability,
        macroDecorators: LAPIS_COMPILER_PKG.lith.macro.decorators,
        macroRegistry: expander.registry,
        macroImportTriggers: expander.importTriggers,
      },
    );
    let fe;
    try {
      fe = await session.compile();
    } finally {
      await session.dispose();
    }
    assert.equal(fe.ok, true, `Frontend failed: ${JSON.stringify(fe.ok ? [] : fe.diagnostics)}`);
    assertNoUnexpandedMacroNodes(fe.hirModules);

    const finMod = makeModuleKey("@lapisui/core", "$finalize");
    const mainMod = makeModuleKey("demo", "main.tsx");
    const domMod = makeModuleKey("@lapisui/core", "src/host/native/session.ts");
    assert.ok(fe.hirModules.has(finMod), "@lapisui/core:$finalize prelude module must be emitted");
    const order = fe.program.initOrder;
    assert.ok(order.indexOf(domMod) < order.indexOf(finMod), "dom.ts must init before @lapisui/core:$finalize");
    assert.ok(order.indexOf(finMod) < order.indexOf(mainMod), "@lapisui/core:$finalize must init before main.tsx");

    if (e2eTools.missing.length === 0) {
      // The Lapis runtime reaches Intl (dev units are not pruned), so the build needs the data provider a real `lith build` has.
      const stdout = await buildAndRunNative(fe, "lp3-jsx-finalize", join(proj, "main.tsx"));
      assert.equal(
        stdout,
        [
          "registered refresh",
          "tag: view class: p-4",
          "count: 4 tripled: 12",
          "p4Id>0: true styles>0: true hasLiteral: true",
          "dynCls: true",
          "derive: true 11",
          "cfn: true 17",
          "",
        ].join("\n"),
      );
    }
  });

  it("3. Live @typelith/i18n t`...` + plural + <Trans> + JSX together with lapis-compiler in a SINGLE pass + both $finalize preludes", async () => {
    const proj = realpathSync(mkdtempSync(join(work, "lith-lp3-i18n-")));
    const ui = join(work, "node_modules", "@lapisui", "kit");
    mkdirSync(ui, { recursive: true });
    writeFileSync(join(ui, "package.json"), JSON.stringify({ exports: {
      "./recipes.json": "./published.json", "./theme": { typelith: "./preset.ts", default: "./web.ts" }
    } }));
    writeFileSync(join(ui, "published.json"), JSON.stringify({ version: 2, recipes: [] }));
    writeFileSync(join(ui, "preset.ts"), "export default { radius: 6 }");
    writeFileSync(join(proj, "lith.theme.ts"), 'export default { extends: ["@lapisui/kit/theme"] }');
    try {
      const lapisDir = writePureLapisRuntime(proj, e2eProfile);
      const i18nDir = writeRealI18nPackage(proj);
      writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", type: "module", lith: { locales: ["en", "zh"] } }));
      writeFileSync(join(proj, "tsconfig.json"), JSON.stringify({
        extends: LITH_TSCONFIG,
        compilerOptions: {
          moduleDetection: "force",
          jsx: "react-jsx",
          jsxImportSource: "@lapisui/core",
          lib: ["esnext", "lith.web"],
          paths: {
            "@lapisui/core": [join(lapisDir, "src/index.ts")],
            "@lapisui/core/jsx-runtime": [join(lapisDir, "src/jsx-runtime.ts")],
            "@typelith/i18n": [join(i18nDir, "src/index.ts")],
            "@typelith/i18n/macro": [join(i18nDir, "src/macro.d.ts")],
            "@typelith/i18n/internal": [join(i18nDir, "src/internal.ts")],
          },
        },
        files: ["main.tsx", join(i18nDir, "src/internal.ts")],
      }));

      writeFileSync(join(proj, "main.tsx"), `
import { View, Text, domState } from "@lapisui/core";
import type { Child, JsxNode } from "@lapisui/core";
import { i18n } from "@typelith/i18n";
import { t, plural, Trans } from "@typelith/i18n/macro";

function greet(name: string, count: number): string {
  return t\`Hello \${name}, \${plural(count, { one: "# item", other: "# items" })}\`;
}

function richView(name: string): JsxNode {
  return (
    <View class="p-2">
      <Trans>Read <Text class="font-bold">the docs</Text>, {name}</Trans>
    </View>
  ) as JsxNode;
}

function renderChild(c: Child): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    let out = "";
    for (let i = 0; i < c.length; i++) out += renderChild(c[i] as Child);
    return out;
  }
  if (c !== null && typeof c === "object") {
    const node = c as JsxNode;
    const p = node.props as { class?: string; children?: Child };
    const cls = p.class !== undefined ? \`[\${p.class}]\` : "";
    return \`<\${node.tag}\${cls}>\${renderChild(p.children)}</\${node.tag}>\`;
  }
  return String(c ?? "");
}

console.log("en1:", greet("Ada", 1));
console.log("en3:", greet("Ada", 3));
console.log("richEn:", renderChild(richView("Ada")));
console.log("hasBold:", domState.literals.has("font-bold"), "hasP2:", domState.literals.has("p-2"));

void i18n.setLocale("zh");
console.log("zh3:", greet("Ada", 3));
console.log("richZh:", renderChild(richView("Ada")));
`);

      // The catalog is a project file on disk; the macro reads it through TirMacroContext.project (the driver's
      // MacroExpander path, as `lith build` runs it on the Node host), never through an inlined option.
      mkdirSync(join(proj, "locales"), { recursive: true });
      writeFileSync(join(proj, "locales", "zh.po"), [
        'msgid "Hello {name}, {count, plural, one {# item} other {# items}}"',
        'msgstr "你好 {name}，{count, plural, other {# 个项目}}"',
        "",
        'msgid "Read <0>the docs</0>, {name}"',
        'msgstr "{name}，请阅读<0>文档</0>"',
        "",
      ].join("\n"));

      const i18nOpts = { sourceLocale: "en", catalogs: "locales/{locale}.po", missing: "error" };
      const { lapisMod, i18nMod } = macrosLoaded;
      const expander = InProcessMacroExpander.of(
        [
          {
            name: "@lapisui/core",
            triggers: LAPIS_COMPILER_PKG.lith.macro.triggers,
            imports: LAPIS_COMPILER_PKG.lith.macro.imports,
            decorators: LAPIS_COMPILER_PKG.lith.macro.decorators,
            macro: lapisMod.macro,
            finalize: lapisMod.finalize,
          },
          { name: "@typelith/i18n", triggers: LAPIS_I18N_PKG.lith.macro.triggers, macro: i18nMod.macro, finalize: i18nMod.finalize },
        ],
        new Map([["@typelith/i18n", i18nOpts]]),
        undefined,
        { dir: proj, dev: false, locales: ["en", "zh"] },
        (path) => (statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path) : undefined),
      );
      // one L2 cache across the sessions below (a later `lith build` of the same project)
      const cache = new InMemoryFrontendCacheStore();
      const openSession = () => createFrontendSession(
        { tsconfigPath: join(proj, "tsconfig.json"), stdRoot: STD_ROOT },
        {
          fs: createNodeReadonlyFs(),
          checker: openChecker(proj),
          cache,
          workers: new DriverFrontendPool(undefined, expander),
          macros: new NoopMacroRunner(),
        },
        {
          stdClosure: true,
          nativeReachability: reachability,
          macroDecorators: LAPIS_COMPILER_PKG.lith.macro.decorators,
          macroRegistry: expander.registry,
          macroImportTriggers: expander.importTriggers,
        },
      );
      const session = openSession();
      let fe;
      try {
        fe = await session.compile();
      } finally {
        await session.dispose();
      }
      assert.equal(fe.ok, true, `Frontend failed: ${JSON.stringify(fe.ok ? [] : fe.diagnostics)}`);
      assertNoUnexpandedMacroNodes(fe.hirModules);
      // the catalog, and the files lapis-compiler's theme lookup probes, are recorded as build inputs (absent files too)
      assert.deepEqual(
        [...fe.macroInputs].sort(),
        ["@app/lith.theme.ts", "@app/locales/zh.po", "@app/node_modules/@lapisui/kit/recipes.json", "@app/package.json",
          "@app/node_modules/@lapisui/kit/package.json", "@app/node_modules/@lapisui/kit/theme", "@app/node_modules/@lapisui/kit/theme.ts",
          "@app/node_modules/@lapisui/kit/theme.tsx", "@app/node_modules/@lapisui/kit/theme.js", "@app/node_modules/@lapisui/kit/theme/index.ts",
          "@app/node_modules/@lapisui/kit/theme/index.js", "@app/../package.json", "@app/../node_modules/@lapisui/kit/package.json",
          "@app/../node_modules/@lapisui/kit/published.json", "@app/../node_modules/@lapisui/kit/preset.ts"].sort(),
        "the files the macros read are recorded as build inputs",
      );

      const lapisFin = makeModuleKey("@lapisui/core", "$finalize");
      const i18nFin = makeModuleKey("@typelith/i18n", "$finalize");
      const mainMod = makeModuleKey("demo", "main.tsx");
      assert.ok(fe.hirModules.has(lapisFin), "@lapisui/core:$finalize prelude module must be emitted");
      assert.ok(fe.hirModules.has(i18nFin), "@typelith/i18n:$finalize prelude module must be emitted");
      const order = fe.program.initOrder;
      assert.ok(order.indexOf(lapisFin) < order.indexOf(mainMod), "@lapisui/core:$finalize must init before main.tsx");
      assert.ok(order.indexOf(i18nFin) < order.indexOf(mainMod), "@typelith/i18n:$finalize must init before main.tsx");

      if (e2eTools.missing.length === 0) {
        const stdout = await buildAndRunNative(fe, "lp3-i18n-trans", join(proj, "main.tsx"));
        assert.equal(
          stdout,
          [
            "en1: Hello Ada, 1 item",
            "en3: Hello Ada, 3 items",
            "richEn: <view[p-2]><fragment>Read <text[font-bold]>the docs</text>, Ada</fragment></view>",
            "hasBold: true hasP2: true",
            "zh3: 你好 Ada，3 个项目",
            "richZh: <view[p-2]><fragment>Ada，请阅读<text[font-bold]>文档</text></fragment></view>",
            "",
          ].join("\n"),
        );
      }

      // The catalog is an input of main.tsx's HIR entry only (recorded with it, validated on lookup), never of
      // the program-wide key: the second unchanged build hits every module, std included
      const total = fe.stats.totalModules;
      const s2 = openSession();
      let warm;
      try {
        warm = await s2.compile();
      } finally {
        await s2.dispose();
      }
      assert.equal(warm.ok, true);
      assert.deepEqual([warm.stats.hirCacheHits, warm.stats.workerCompiledModules], [total, 0], "second unchanged build");

      assert.deepEqual(warm.macroInputs, fe.macroInputs);
      for (const file of ["package.json", "published.json", "preset.ts"]) {
        assert.ok(warm.dependencies.watchedFiles.has(realpathSync(join(ui, file))), file);
      }
      assert.ok(warm.dependencies.missingCandidateDirs.has(join(proj, "node_modules", "@lapisui")));

      // editing the catalog re-expands only the module whose macros read it
      const po = join(proj, "locales", "zh.po");
      writeFileSync(po, readFileSync(po, "utf8").replace("你好", "您好"));
      const s3 = openSession();
      try {
        const edited = await s3.compile();
        assert.equal(edited.ok, true);
        assert.deepEqual([edited.stats.hirCacheHits, edited.stats.workerCompiledModules], [total - 1, 1], "after editing zh.po");
        assert.notEqual(edited.hirModules.get(mainMod).contentHash, fe.hirModules.get(mainMod).contentHash);

        // `lith watch`: the catalog is not a source change; the next round of the same session re-expands main.tsx alone
        writeFileSync(po, readFileSync(po, "utf8").replace("您好", "你好呀"));
        const round = await s3.compile({ changes: [] });
        assert.equal(round.ok, true);
        assert.equal(round.stats.workerCompiledModules, 1, "watch round after editing zh.po");
        assert.equal(round.reusedModules.has(mainMod), false);
        assert.equal(round.reusedModules.size, total - 1, "every other module (std included) is reused as is");
        assert.notEqual(round.hirModules.get(mainMod).contentHash, edited.hirModules.get(mainMod).contentHash);
      } finally {
        await s3.dispose();
        await expander.close();
      }
    } finally {
      rmSync(proj, { recursive: true, force: true });
    }
  });
});
