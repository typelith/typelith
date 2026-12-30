#!/usr/bin/env node
// C3 IR Spine (`tests/spine/**/*.spine.md`): curated orthogonal micro-probes (<=55 code LOC each)
// cutting vertically through all four compiler IR stages on one shared in-memory pipeline:
//
//   TS / TSX Source  ->  TIR (checker)  ->  [T2 Macros: Lapis / i18n / Serde / FFI]  ->  HIR (T3..T6)  ->  MIR (M1..M4)  ->  LLVM IR (M5)
//
// Modes:
//   node --import ./packages/host-node/src/ts-loader.mjs tools/ir-spine.mjs [--check] [--filter <subpath>]
//   node --import ./packages/host-node/src/ts-loader.mjs tools/ir-spine.mjs --contracts-only [--filter <subpath>]
//   node --import ./packages/host-node/src/ts-loader.mjs tools/ir-spine.mjs --update [--filter <subpath>]
//   node --import ./packages/host-node/src/ts-loader.mjs tools/ir-spine.mjs --show <subpath>
//
// Supported probe directives inside the ```ts or ```tsx block:
//   // @proves: <compiler invariant proved by this probe>   (REQUIRED)
//   // @fn: <functionName>                                  (focus MIR/LL snapshot on one function)
//   // @ll-scope: unit                                      (capture whole module LL even when @fn is set)
//   // @ll-scope: program                                   (every LL unit of the program, std included)
//   // @module: <moduleKeySuffix>                           (inspect a specific module, e.g. @lapisui/core:$finalize or dep.ts)
//   // @macro: lapis | lapis+i18n                           (enable real packages/lapis-compiler & @typelith/i18n TIR macros)
//   // @lib: lith                                           (enable lith:* stdlib types like lith:serde, lith:ffi)
//   // @mode: release | dev                                 (default: release; dev exercises dev-pipeline & hot fslots)
//   // @verify-full: true                                   (exercise full tv-verify-tir Lean subtype cross-check)
//   // @fates: true                                         (exercise mir/analysis/escape-report.ts FateLog tracking)
//   // @file: <relPath.ts>                                  (split multi-module micro-probe within the single code block)
//   // @(tir|hir|mir|ll)-(require|forbid): <literal or /regex/flags>
//
// Exit codes:
//   0: all selected spine probes pass hard contracts (and snapshots when present / --check)
//   1: contract violation, compile error, unexpanded macro AST in HIR, or snapshot drift

import { options } from "./lib/cli.mjs";
import { spineProfile, writePureLapisRuntime, writeRealI18nPackage } from "./lib/lapis-fixture.mjs";
import { existsSync, mkdirSync, mkdtempSync, globSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession,
} from "../packages/compiler/src/fe/index.ts";
import { InProcessMacroExpander } from "../packages/compiler/src/fe/macro-worker.ts";
import { DriverFrontendPool } from "../packages/compiler/src/driver/workers/fe-pool.ts";
import { devEmitContext, emitDevUnits } from "../packages/compiler/src/driver/pipeline.ts";
import { HotImageState } from "../packages/compiler/src/driver/watch/watch.ts";
import { asNodeId } from "../packages/compiler/src/hir/ids.ts";
import { TK_DECORATOR, TK_JSX_ATTR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD } from "../packages/compiler/src/hir/schema.ts";
import { verifyHirSeg } from "../packages/compiler/src/hir/verify/verify.ts";
import { decodeTreeSeg } from "../packages/compiler/src/hir/wire/wire.ts";
import { dumpTreeSeg } from "../packages/compiler/src/hir/tree/dump.ts";
import { FateLog } from "../packages/compiler/src/mir/analysis/escape-report.ts";
import { printFunc, printModule } from "../packages/compiler/src/mir/ir/print.ts";
import { lowerProgramDev } from "../packages/compiler/src/mir/pipeline/dev-pipeline.ts";
import { releaseLowering } from "../packages/compiler/src/mir/pipeline/release-pipeline.ts";
import { sym } from "../packages/compiler/src/emit/ir/m5-mangle.ts";
import { checkoutAbi } from "../packages/compiler/test/support/rt-table.mjs";
import { createNodeReadonlyFs } from "../packages/host-node/src/frontend-host.mjs";
import { openChecker } from "./lib/checker.mjs";
import { loadNodeTypedMacro } from "../packages/host-node/src/typed-macro.mjs";
import { end } from "./lib/end.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPINE_DIR = join(LITH, "tests/spine");
const STD_ROOT = join(LITH, "packages/std");
const LITH_TSCONFIG = join(LITH, "packages/tsconfig/tsconfig.json");
const LAPIS_I18N_SRC = join(LITH, "packages/i18n/src");
const LAPIS_COMPILER_ENTRY = join(LITH, "packages/lapis-compiler/src/lith-macro.ts");
const LAPIS_STYLE_FIELDS = join(LITH, "packages/lapis-compiler/src/generated/style-fields.ts");

const STAGES = ["tir", "hir", "mir", "ll"];
const MAX_CODE_LINES = 55;

export function discoverSpineFiles(dir = SPINE_DIR, out = []) {
  if (!existsSync(dir)) return out;
  for (const path of globSync("**/*.spine.md", { cwd: dir })) out.push(join(dir, path));
  return out.sort();
}

/**
 * Parse a `.spine.md` document:
 * - First ```ts or ```tsx block is the TypeScript/TSX micro-probe source + `// @...` directives.
 * - Optional `// @file: helper.ts` markers inside the source split extra files before the entry file (`main.ts` / `main.tsx`).
 * - Optional stage sections `### TIR`, `### HIR`, `### MIR`, `### LL` hold normalized snapshots.
 */
export function parseSpineDoc(markdown, label = "<spine>") {
  const tsMatch = /```(tsx?)\r?\n([\s\S]*?)```/.exec(markdown);
  if (!tsMatch) throw new Error(`${label}: missing \`\`\`ts or \`\`\`tsx source block`);
  const lang = tsMatch[1]; // "ts" | "tsx"
  const entryName = lang === "tsx" ? "main.tsx" : "main.ts";
  const source = tsMatch[2].replace(/\r\n/g, "\n").trimEnd() + "\n";

  let proves = "";
  let focusFn = undefined;
  let llScope = "fn";
  let targetModule = undefined;
  let macroMode = undefined; // undefined | "lapis" | "lapis+i18n"
  let extraLib = false;
  let mode = "release"; // "release" | "dev"
  let verifyFull = false;
  let fates = false;
  const contracts = []; // { stage, kind: "require" | "forbid", pattern }

  const files = new Map();
  let currentFile = entryName;
  let currentLines = [];
  const flushFile = () => {
    if (currentLines.length > 0 || !files.has(currentFile)) {
      const prev = files.get(currentFile) ?? "";
      files.set(currentFile, prev + currentLines.join("\n") + "\n");
    }
    currentLines = [];
  };

  for (const rawLine of source.split("\n")) {
    const m = /^\s*\/\/\s*@([a-z-]+)\s*:\s*(.+)$/.exec(rawLine);
    if (m) {
      const [, tag, val] = m;
      const trimmed = val.trim();
      if (tag === "file") {
        flushFile();
        currentFile = trimmed;
        continue;
      } else if (tag === "proves") proves = trimmed;
      else if (tag === "fn") focusFn = trimmed;
      else if (tag === "ll-scope" && (trimmed === "unit" || trimmed === "program")) llScope = trimmed;
      else if (tag === "module") targetModule = trimmed;
      else if (tag === "macro") {
        if (trimmed !== "lapis" && trimmed !== "lapis+i18n") {
          throw new Error(`${label}: unsupported @macro "${trimmed}" (expected lapis or lapis+i18n)`);
        }
        macroMode = trimmed;
      } else if (tag === "lib") {
        if (trimmed === "lith") extraLib = true;
        else throw new Error(`${label}: unsupported @lib "${trimmed}" (expected lith)`);
      } else if (tag === "mode") {
        if (trimmed !== "release" && trimmed !== "dev") {
          throw new Error(`${label}: unsupported @mode "${trimmed}" (expected release or dev)`);
        }
        mode = trimmed;
      } else if (tag === "verify-full") verifyFull = trimmed === "true";
      else if (tag === "fates") fates = trimmed === "true";
      else {
        const cm = /^(tir|hir|mir|ll)-(require|forbid)$/.exec(tag);
        if (cm) contracts.push({ stage: cm[1], kind: cm[2], pattern: trimmed });
        else throw new Error(`${label}: unknown spine directive @${tag}`);
      }
    }
    currentLines.push(rawLine);
  }
  flushFile();
  if (!files.has(entryName)) files.set(entryName, "\n");

  if (!proves) throw new Error(`${label}: missing required '// @proves: <compiler invariant>' header`);
  const codeLines = source.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("//")).length;
  if (codeLines > MAX_CODE_LINES) {
    throw new Error(`${label}: probe has ${codeLines} code lines (cap is ${MAX_CODE_LINES} to keep IR Spine minimal)`);
  }

  const snapshots = {};
  for (const stage of STAGES) {
    const re = new RegExp(`### ${stage.toUpperCase()}\\r?\\n\`\`\`[a-z]*\\r?\\n([\\s\\S]*?)\`\`\``, "i");
    const sm = re.exec(markdown);
    if (sm) snapshots[stage] = sm[1].replace(/\r\n/g, "\n").trimEnd();
  }

  const headEnd = tsMatch.index + tsMatch[0].length;
  const headerPrefix = markdown.slice(0, headEnd).replace(/\r\n/g, "\n").trimEnd();

  return {
    headerPrefix, lang, entryName, source, files, proves, focusFn, llScope,
    targetModule, macroMode, extraLib, mode, verifyFull, fates, contracts, snapshots,
  };
}

/** Normalize ephemeral 16-hex symbol hashes so snapshots stay stable across unrelated module layout tweaks. */
export function normalizeIrText(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\.[0-9a-f]{16}\b/g, ".<H>")
    .replace(/_[0-9a-f]{16}\b/g, "_<H>")
    .replace(/@[0-9a-f]{16}\b/g, "@<H>")
    .trimEnd();
}

function matches(pattern, text) {
  const last = pattern.lastIndexOf("/");
  if (pattern.startsWith("/") && last > 0) return new RegExp(pattern.slice(1, last), pattern.slice(last + 1)).test(text);
  return text.includes(pattern);
}

export function evaluateContracts(stages, contracts) {
  const failures = [];
  for (const c of contracts) {
    const matched = matches(c.pattern, stages[c.stage] ?? "");
    if (c.kind === "require" && !matched) {
      failures.push(`@${c.stage}-require failed: expected to find ${c.pattern}`);
    } else if (c.kind === "forbid" && matched) {
      failures.push(`@${c.stage}-forbid failed: forbidden pattern ${c.pattern} appeared in ${c.stage.toUpperCase()}`);
    }
  }
  return failures;
}

/**
 * Positive control of @*-forbid: a pattern no compiled module ever prints (a renamed or misspelled runtime symbol) forbids
 * nothing. Drops from `open` ("<stage> <pattern>") every pattern that some module of this probe, std included, does print. A
 * TIR node kind the frontend must lower away (`@hir-forbid: TK_...`) is looked up in the TIR as well.
 */
export function closeControls(open, all) {
  for (const from of STAGES) {
    const wanted = [...open].filter((key) => key.startsWith(`${from} `) || (from === "tir" && key.startsWith("hir TK_")));
    if (wanted.length === 0) continue;
    for (const text of all[from]()) {
      for (const key of wanted) if (open.has(key) && matches(key.slice(key.indexOf(" ") + 1), text)) open.delete(key);
      if (!wanted.some((key) => open.has(key))) break;
    }
  }
}

export function renderSpineDoc(parsed, stages) {
  const langOf = { tir: "text", hir: "text", mir: "text", ll: "llvm" };
  const blocks = [parsed.headerPrefix, ""];
  for (const st of STAGES) {
    blocks.push(`### ${st.toUpperCase()}`, `\`\`\`${langOf[st]}`, stages[st], "```", "");
  }
  return blocks.join("\n").trimEnd() + "\n";
}

class CapturingCacheStore {
  constructor(backing) {
    this.backing = backing;
    this.tirByModule = new Map();
  }
  getTir(k) { return this.backing.getTir(k); }
  putTir(k, entry) {
    const seg = decodeTreeSeg(entry.ltre);
    this.tirByModule.set(String(seg.moduleKey), seg);
    this.backing.putTir(k, entry);
  }
  getHir(k) { return this.backing.getHir(k); }
  putHir(k, entry) { this.backing.putHir(k, entry); }
}

const sharedBaseCache = new InMemoryFrontendCacheStore();
const sharedLibCache = new InMemoryFrontendCacheStore();
const sharedMacroCache = new InMemoryFrontendCacheStore();

let cachedMacroEnv = undefined;

async function ensureMacroEnv() {
  if (cachedMacroEnv !== undefined) return cachedMacroEnv;
  if (!existsSync(LAPIS_STYLE_FIELDS)) {
    const { generateStyleFields } = await import("./lapis/gen-style-fields.mjs");
    await generateStyleFields();
  }
  const lapisCompilerPkg = JSON.parse(readFileSync(join(LITH, "packages/lapis-compiler/package.json"), "utf8"));
  const i18nPkg = JSON.parse(readFileSync(join(LITH, "packages/i18n/package.json"), "utf8"));
  const lapisMod = await loadNodeTypedMacro(LAPIS_COMPILER_ENTRY);
  const i18nMod = await loadNodeTypedMacro(join(LAPIS_I18N_SRC, "lith-macro.ts"));

  // Shared pure-TS Lapis + @typelith/i18n runtime shim directory (mirrors fe-lapis-e2e.test.mjs, built once per process)
  const shimRoot = realpathSync(mkdtempSync(join(tmpdir(), "lith-spine-lapis-shim-")));
  process.on("exit", () => { try { rmSync(shimRoot, { recursive: true, force: true }); } catch {} });

  const lapisDir = writePureLapisRuntime(shimRoot, spineProfile);
  const i18nDir = writeRealI18nPackage(shimRoot);

  cachedMacroEnv = {
    lapisDir,
    i18nDir,
    lapisCompilerPkg,
    i18nPkg,
    lapisMod,
    i18nMod,
    decorators: lapisCompilerPkg.lith.macro.decorators,
  };
  return cachedMacroEnv;
}

function assertNoUnexpandedMacroAst(hirModules) {
  for (const [mod, seg] of hirModules) {
    const v = verifyHirSeg(seg);
    if (!v.ok) throw new Error(`verifyHirSeg failed for ${mod}: ${JSON.stringify(v.diagnostics)}`);
    for (let id = 1; id < seg.nodeCount; id++) {
      const k = seg.kindOf(asNodeId(id));
      if (k === TK_JSX_ELEM || k === TK_JSX_FRAG || k === TK_JSX_ATTR || k === TK_JSX_SPREAD || k === TK_DECORATOR) {
        throw new Error(`Unexpanded macro AST node kind ${k} survived into HIR of ${mod}`);
      }
    }
  }
}

export async function compileSpineStages(docOrSource, opts = {}) {
  const doc = typeof docOrSource === "string"
    ? {
        entryName: "main.ts",
        files: new Map([["main.ts", docOrSource]]),
        focusFn: opts.focusFn,
        llScope: opts.llScope ?? "fn",
        targetModule: opts.targetModule,
        macroMode: opts.macroMode,
        extraLib: opts.extraLib ?? false,
        mode: opts.mode ?? "release",
        verifyFull: opts.verifyFull ?? false,
        fates: opts.fates ?? false,
      }
    : docOrSource;

  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-spine-")));
  const backingCache = doc.macroMode ? sharedMacroCache : doc.extraLib ? sharedLibCache : sharedBaseCache;
  const capture = new CapturingCacheStore(backingCache);
  try {
    const pkgJson = { name: "demo", type: "module" };
    if (doc.macroMode === "lapis+i18n") pkgJson.lith = { locales: ["en", "zh"] };
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkgJson));

    const libs = doc.extraLib ? ["esnext", "lith.web", "lith", "lith.ffi"] : ["esnext", "lith.web"];
    const compilerOptions = {
      moduleDetection: "force",
      lib: libs,
    };
    let workers = new InlineSerialWorkerPool();
    let sessionOpts = { stdClosure: true, verifyFull: doc.verifyFull };
    const extraTsFiles = [];

    if (doc.macroMode) {
      const env = await ensureMacroEnv();
      const withI18n = doc.macroMode === "lapis+i18n";
      const specs = [
        {
          name: "@lapisui/core",
          triggers: env.lapisCompilerPkg.lith.macro.triggers,
          imports: env.lapisCompilerPkg.lith.macro.imports,
          decorators: env.lapisCompilerPkg.lith.macro.decorators,
          macro: env.lapisMod.macro,
          finalize: env.lapisMod.finalize,
        },
        ...(withI18n
          ? [{
              name: "@typelith/i18n",
              triggers: env.i18nPkg.lith.macro.triggers,
              macro: env.i18nMod.macro,
              finalize: env.i18nMod.finalize,
            }]
          : []),
      ];
      const macroOpts = withI18n
        ? new Map([["@typelith/i18n", { sourceLocale: "en", catalogs: "locales/{locale}.po", missing: "source" }]])
        : new Map();
      const expander = InProcessMacroExpander.of(
        specs,
        macroOpts,
        undefined,
        { dir, dev: doc.mode === "dev", locales: withI18n ? ["en", "zh"] : undefined },
        (p) => (statSync(p, { throwIfNoEntry: false })?.isFile() ? readFileSync(p) : undefined),
      );
      workers = new DriverFrontendPool(undefined, expander);
      if (doc.entryName.endsWith(".tsx")) {
        compilerOptions.jsx = "react-jsx";
        compilerOptions.jsxImportSource = "@lapisui/core";
      }
      compilerOptions.customConditions = ["typelith", "lith"];
      compilerOptions.paths = {
        "@lapisui/core": [join(env.lapisDir, "src/index.ts")],
        "@lapisui/core/jsx-runtime": [join(env.lapisDir, "src/jsx-runtime.ts")],
        "@lapisui/core/signals": [join(env.lapisDir, "src/signals/index.ts")],
        "@lapisui/core/native-test": [join(env.lapisDir, "src/host/native/session.ts")],
        ...(withI18n
          ? {
              "@typelith/i18n": [join(env.i18nDir, "src/index.ts")],
              "@typelith/i18n/macro": [join(env.i18nDir, "src/macro.d.ts")],
              "@typelith/i18n/internal": [join(env.i18nDir, "src/internal.ts")],
            }
          : {}),
      };
      if (withI18n) extraTsFiles.push(join(env.i18nDir, "src/internal.ts"));
      sessionOpts = {
        ...sessionOpts,
        macroDecorators: env.decorators,
        macroRegistry: expander.registry,
        macroImportTriggers: expander.importTriggers,
      };
    }

    const fileNames = [];
    for (const [relName, content] of doc.files) {
      const fullPath = join(dir, relName);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content);
      if ((relName.endsWith(".ts") || relName.endsWith(".tsx")) && relName !== "lith.theme.ts") fileNames.push(relName);
    }
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG,
      compilerOptions,
      files: [...fileNames, ...extraTsFiles],
    }));

    const session = createFrontendSession(
      { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT, appModules: [] },
      { fs: createNodeReadonlyFs(), checker: openChecker(dir), cache: capture, workers, macros: new NoopMacroRunner() },
      sessionOpts,
    );
    let fe;
    try {
      fe = await session.compile();
      if (!fe.ok) throw new Error(`Frontend diagnostics: ${JSON.stringify(fe.diagnostics)}`);
    } finally {
      await session.dispose();
    }

    if (doc.macroMode) {
      assertNoUnexpandedMacroAst(fe.hirModules);
    }

    const defaultSuffix = `:${doc.entryName}`;
    const modKey = doc.targetModule
      ? ([...fe.hirModules.keys()].find((k) => k === doc.targetModule || k.endsWith(`:${doc.targetModule}`) || k.endsWith(doc.targetModule)) ?? doc.targetModule)
      : ([...fe.hirModules.keys()].find((k) => k === `demo:${doc.entryName}` || k.endsWith(defaultSuffix)) ?? `demo:${doc.entryName}`);

    const hirSeg = fe.hirModules.get(modKey);
    if (!hirSeg) throw new Error(`Missing HIR segment for ${modKey} (available: ${[...fe.hirModules.keys()].filter((k) => !k.startsWith("lith:") && !k.startsWith("std:")).join(", ")})`);

    // Synthesized prelude modules (e.g. @lapisui/core:$finalize) originate in t2 finalize rather than in the TIR of the checker
    const entryModKey = [...fe.hirModules.keys()].find((k) => k === `demo:${doc.entryName}` || k.endsWith(defaultSuffix)) ?? modKey;
    const tirSeg = capture.tirByModule.get(modKey) ?? capture.tirByModule.get(entryModKey);
    const tirText = tirSeg ? dumpTreeSeg(tirSeg) : `(synthesized module "${modKey}" — no pre-macro TIR segment)`;

    let mirMods = [];
    const lowering = (view, hirModules) => {
      if (doc.mode === "dev") {
        const out = lowerProgramDev(view, hirModules);
        mirMods = out;
        return out;
      }
      const fateLog = doc.fates ? new FateLog(view) : undefined;
      const out = releaseLowering({ fates: fateLog, verifyEachPass: true })(view, hirModules);
      if (fateLog) fateLog.report();
      mirMods = out;
      return out;
    };
    const devManifest = {
      layoutHash: 1n,
      layoutSymbol: "lith_layout_v1",
      triple: "x86_64-unknown-linux-gnu",
      abi: checkoutAbi,
      hot: doc.mode === "dev",
    };
    if (doc.mode === "dev") {
      const ctx = devEmitContext(fe, devManifest);
      const hotState = new HotImageState(ctx);
      hotState.plan(ctx, new Set(), 1);
    }
    const emitOpts = {
      ...devManifest,
      ...(doc.mode === "dev" ? { lineTables: true } : {}),
    };
    const units = emitDevUnits(fe, emitOpts, lowering, undefined, doc.mode !== "dev");
    const mainUnit = units.find((u) => u.name === sym.moduleUnit(modKey));
    if (!mainUnit) throw new Error(`Missing emitted LL unit for ${modKey}`);

    const mainMir = mirMods.find((m) => m.mir1.moduleKey === modKey);
    if (!mainMir) throw new Error(`Missing MIR module for ${modKey}`);
    let mirText;
    if (doc.focusFn) {
      const targetDef = `${modKey}#${doc.focusFn}`;
      const hit = mainMir.instances.find((inst) => inst.defKey === targetDef || inst.defKey.endsWith(`#${doc.focusFn}`) || inst.defKey.includes(`#${doc.focusFn}@`));
      if (!hit) throw new Error(`Function ${doc.focusFn} not found in the MIR of ${modKey}`);
      mirText = printFunc(mainMir.mir1, hit.func);
    } else {
      mirText = printModule(mainMir.mir1, mainMir.instances.map((inst) => inst.func));
    }

    let llRaw = doc.llScope === "program" ? units.map((u) => u.llText).join("\n") : mainUnit.llText;
    if (doc.focusFn && doc.llScope === "fn") {
      const fnSym = sym.fn(`${modKey}#${doc.focusFn}`);
      const re = new RegExp(`define\\s+[^\\n]*@"?${fnSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"?\\([^\\n]*\\)\\s*\\{[\\s\\S]*?\\n\\}`);
      const m = re.exec(llRaw);
      if (!m) throw new Error(`Function ${doc.focusFn} (${fnSym}) not found in emitted LL of ${modKey}`);
      llRaw = m[0];
    }

    return {
      tir: normalizeIrText(tirText),
      hir: normalizeIrText(dumpTreeSeg(hirSeg)),
      mir: normalizeIrText(mirText),
      ll: normalizeIrText(llRaw),
      // every module of this program, std included (closeControls)
      all: {
        *tir() { for (const seg of capture.tirByModule.values()) yield normalizeIrText(dumpTreeSeg(seg)); },
        *hir() { for (const seg of fe.hirModules.values()) yield normalizeIrText(dumpTreeSeg(seg)); },
        *mir() { for (const m of mirMods) yield normalizeIrText(printModule(m.mir1, m.instances.map((inst) => inst.func))); },
        *ll() { for (const u of units) yield normalizeIrText(u.llText); },
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const opts = options(process.argv.slice(2), ["show", "filter"], ["check", "update", "contracts-only"]);
  const { update, "contracts-only": contractsOnly } = opts;
  const filter = opts.show ?? opts.filter ?? "";

  const files = discoverSpineFiles().filter((f) => relative(SPINE_DIR, f).includes(filter ?? ""));
  if (files.length === 0) {
    console.error(`ir-spine: no .spine.md files matched filter "${filter}" under tests/spine/`);
    process.exit(1);
  }

  // Always parse & validate doc headers/line-caps first
  const parsedDocs = files.map((file) => ({
    file,
    rel: relative(LITH, file),
    doc: parseSpineDoc(readFileSync(file, "utf8"), relative(LITH, file)),
  }));

  let failed = 0;
  const t0 = performance.now();
  const open = new Set(parsedDocs.flatMap(({ doc }) => doc.contracts.filter((c) => c.kind === "forbid").map((c) => `${c.stage} ${c.pattern}`)));
  for (const { file, rel, doc } of parsedDocs) {
    try {
      const stages = await compileSpineStages(doc);
      closeControls(open, stages.all);
      if (opts.show !== undefined) {
        console.log(renderSpineDoc(doc, stages));
      }
      const contractErrors = evaluateContracts(stages, doc.contracts);
      if (contractErrors.length > 0) {
        failed++;
        for (const err of contractErrors) console.error(`FAIL  ${rel}: ${err}`);
        continue;
      }
      if (update) {
        writeFileSync(file, renderSpineDoc(doc, stages));
        console.log(`UPDATED  ${rel}`);
      } else if (!contractsOnly) {
        for (const st of STAGES) {
          if (doc.snapshots[st] !== undefined && doc.snapshots[st] !== stages[st]) {
            failed++;
            console.error(`FAIL  ${rel}: ${st.toUpperCase()} snapshot drifted (run ir-spine.mjs --update to refresh after reviewing)`);
          }
        }
      }
    } catch (e) {
      failed++;
      console.error(`FAIL  ${rel}: ${e.message}`);
    }
  }

  // A filtered run sees only some modules, so an unmatched pattern proves nothing there.
  if (filter === "") {
    for (const key of open) {
      failed++;
      console.error(`FAIL  @${key.replace(" ", "-forbid: ")} matches nothing any probe program compiles to, so it forbids nothing (renamed or misspelled?)`);
    }
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  if (failed > 0) {
    console.error(`ir-spine: ${failed} failure(s) across ${parsedDocs.length} probe(s) (${elapsed}s)`);
    await end(1);
  }
  console.log(`ir-spine: ${parsedDocs.length} probe(s) verified across TIR -> HIR -> MIR -> LL (${elapsed}s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
