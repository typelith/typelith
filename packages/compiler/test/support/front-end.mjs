// Test support: puts source into a temporary project and runs FrontendSession, from source, over the checker of the native compiler (tools/lib/checker.mjs), giving HIR and AssembledProgram.

import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LIB_FILES, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, buildProjectSpec,
  checkRequiredCompilerOptions, createFrontendSession, defaultCompilerOptions, stdRootsOf,
} from "../../src/fe/index.ts";
import { createNodeReadonlyFs } from "../../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../../tools/lib/checker.mjs";
import { stdMacroRunner } from "./std-macros.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = resolve(HERE, "../fixtures/checker");
const STD_ROOT = resolve(HERE, "../../../std");
/** Required checker options: the temporary project inherits @typelith/tsconfig through extends; the frontend does not fill them in memory. */
export const LITH_TSCONFIG = resolve(HERE, "../../../tsconfig/tsconfig.json");
const SHARED_CACHE = new InMemoryFrontendCacheStore();

export function failInGate(missing) {
  if (process.env.LITH_GATE_TEST_FILES !== undefined) throw new Error(`gate prerequisites missing: ${missing.join("; ")}`);
}

export function openFresh(dir, project, opts) {
  const checker = openChecker(dir);
  return createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), ...project },
    {
      fs: createNodeReadonlyFs(),
      checker,
      cache: new InMemoryFrontendCacheStore(),
      workers: new InlineSerialWorkerPool(),
      macros: stdMacroRunner,
    },
    opts,
  );
}

export async function compileFresh(dir, project, opts) {
  const session = openFresh(dir, project, opts);
  try {
    return await session.compile();
  } finally {
    await session.dispose();
  }
}

/**
 * Parses the project config through the checker (lithConfig) and builds the ProjectSpec, with the same diagnostics as FrontendSession startup (the config errors of TypeScript, TSS0003,
 * TSS0001 / TSS0002). `opts`: ResolveProjectSpecOptions. Returns `{ spec, config, diagnostics }`.
 */
export async function resolveProject(opts) {
  const fs = createNodeReadonlyFs();
  const client = openChecker(opts.tsconfigPath !== undefined ? dirname(opts.tsconfigPath) : opts.stdRoot);
  try {
    const config = await client.projectConfig({
      tsconfigPath: opts.tsconfigPath,
      libDir: stdRootsOf(opts.stdRoot, fs).stdLibDir,
      defaultLibs: DEFAULT_LIB_FILES,
    });
    const options = opts.tsconfigPath !== undefined ? (config.options ?? {}) : defaultCompilerOptions();
    const built = buildProjectSpec(opts, config, options, fs);
    return { spec: built.spec, config, diagnostics: [...config.errors, ...checkRequiredCompilerOptions(config), ...built.diagnostics] };
  } finally {
    await client.close();
  }
}

/**
 * Compiles a source (single-file project main.ts) or takes an existing file URL as entry; returns FrontendSession's output. `opts.stdClosure`: pulls the std implementation modules the program uses into the whole program,
 * including the language items the backend must call. `extraFiles`: other files of the same project (name → content),
 * all listed in tsconfig files (main.ts need not import them). `workers`: the frontend's WorkerPool (in-process serial by default). `lib`: tsconfig lib (add "lith" for `lith:*` platform modules).
 */
/** `rawFiles`: files written into the project directory but not listed in tsconfig files (such as a subdirectory's package.json). `appModules`: native app modules derived from the liblith.a manifest (the registration entries written by writeAppModules of driver/project/app-modules.ts; the project's package name is demo). */
export async function compileSource(source, { macros, stdRoot = STD_ROOT, cache = SHARED_CACHE, targetOs, ...opts } = {}, extraFiles = {}, workers = new InlineSerialWorkerPool(), lib = ["esnext", "lith.web"], appModules = [], rawFiles = {}) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-mir-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  const entry = source instanceof URL ? fileURLToPath(source) : "main.ts";
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib, ...(source instanceof URL ? { allowImportingTsExtensions: true, noEmit: true } : {}) },
    files: [entry, ...Object.keys(extraFiles)],
  }));
  if (!(source instanceof URL)) writeFileSync(join(dir, entry), source);
  for (const [name, text] of Object.entries(rawFiles)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
  for (const [name, text] of Object.entries(extraFiles)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
  const checker = openChecker(dir, { targetOs });
  const session = createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), stdRoot, appModules },
    { fs: createNodeReadonlyFs(), checker, cache, workers, macros: macros ?? (workers instanceof InlineSerialWorkerPool ? stdMacroRunner : new NoopMacroRunner()) },
    opts,
  );
  try {
    const out = await session.compile();
    if (!out.ok) throw new Error(`frontend failed: ${JSON.stringify(out.diagnostics)}`);
    return out;
  } finally {
    await session.dispose();
  }
}

/** A checker with what it was asked: `calls`, requests by method; `emitted`, how often each file was written; `tir`, the last answer for it. */
export function recordingChecker(dir) {
  const checker = openChecker(dir), rec = { calls: new Map(), emitted: new Map(), tir: new Map(), round: 0 };
  const { request, emitModulesTir } = checker;
  checker.request = (method, params) => {
    rec.calls.set(method, (rec.calls.get(method) ?? 0) + 1);
    return request.call(checker, method, params);
  };
  checker.emitModulesTir = async (req) => {
    const out = await emitModulesTir.call(checker, req);
    req.modules.forEach((m, i) => {
      rec.emitted.set(m.file, (rec.emitted.get(m.file) ?? 0) + 1);
      rec.tir.set(m.file, { round: rec.round, ...out[i] });
    });
    return out;
  };
  return { checker, rec };
}
