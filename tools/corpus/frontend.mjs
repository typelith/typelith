// The frontend step from source in Node, for the tools that need TIR or HIR in their own process: one temporary project per program
// (tsconfig only extends @typelith/tsconfig, moduleDetection: force, files: [program]), through FrontendSession over the checker of
// the native compiler (tools/lib/checker.mjs), with verifyHirSeg on each module's HIR. std is compiled along (session options given
// by the caller; the dev chain also uses the real HIR references of stdClosure).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyHirSeg } from "../../packages/compiler/src/hir/index.ts";
import { InlineSerialWorkerPool, createFrontendSession } from "../../packages/compiler/src/fe/index.ts";
import { cacheVersions } from "../../packages/compiler/src/driver/cache/keys.ts";
import { sessionOptionsFingerprint } from "../../packages/compiler/src/driver/cache/frontend-store.ts";
import { ENTRY_PROJECT_DESCRIBE, writeEntryProject } from "../../packages/compiler/src/driver/project/entry-project.ts";
import { nodeCacheInputs } from "../../packages/host-node/src/cache-inputs.mjs";
import { createNodeDriverHost } from "../../packages/host-node/src/driver-host.mjs";
import { createNodeReadonlyFs } from "../../packages/host-node/src/frontend-host.mjs";
import { openChecker } from "../lib/checker.mjs";
import { stdMacroRunner } from "../../packages/compiler/test/support/std-macros.mjs";

// the required checker options come from @typelith/tsconfig (the frontend only asserts them)
const LITH_TSCONFIG = fileURLToPath(new URL("../../packages/tsconfig/tsconfig.json", import.meta.url));

/**
 * Resolves the optional suite tsconfig for a corpus case. A native FFI suite opts in through its own `tsconfig.json`
 * alongside `ffiLibrary`; other cases inherit `@typelith/tsconfig`.
 * @param {{ ffiLibrary?: string } | undefined} c
 * @returns {string | undefined}
 */
export function resolveCaseTsconfig(c) {
  return c?.ffiLibrary ? join(dirname(c.ffiLibrary), "tsconfig.json") : undefined;
}

/**
 * Resolves `{ baseTsconfig, versions }` for a corpus case so suites with a custom tsconfig
 * stay isolated from the default entry project's frontend tier0 cache.
 * @param {object} o
 * @param {{ ffiLibrary?: string } | undefined} o.caseInfo
 * @param {object | undefined} o.tier0
 * @param {import("../../packages/compiler/src/driver/cache/keys.ts").CacheVersions | undefined} o.defaultVersions
 * @param {string} o.checker   the binary that has the checker
 * @param {string | undefined} [o.libllvm]
 * @param {string} o.stdRoot
 * @param {import("../../packages/compiler/src/fe/session-types.ts").FrontendSessionOptions} o.options
 */
export function resolveCaseFrontendProject({ caseInfo, tier0, defaultVersions, checker, libllvm, stdRoot, options }) {
  const baseTsconfig = resolveCaseTsconfig(caseInfo);
  if (!baseTsconfig || !tier0) return { baseTsconfig, versions: defaultVersions };
  const versions = cacheVersions(nodeCacheInputs({
    checker,
    libllvm,
    stdRoot,
    options: sessionOptionsFingerprint(options, ENTRY_PROJECT_DESCRIBE + readFileSync(baseTsconfig, "utf8")),
  }));
  return { baseTsconfig, versions };
}

/**
 * @param {object} o
 * @param {string} [o.baseTsconfig] optional suite base tsconfig (default @typelith/tsconfig)
 * @param {string} o.file     program entry (absolute path)
 * @param {string} o.dir      existing empty directory: the temporary project is written here (the caller deletes it)
 * @param {string} o.stdRoot  packages/std
 * @param {import("../../packages/compiler/src/fe/host.ts").FrontendCacheStore} o.cache
 * @param {import("../../packages/compiler/src/fe/session-types.ts").FrontendSessionOptions} o.options
 * @returns {Promise<{ out: object } | { rejected: { code: string, message: string, line?: number }[] } | { crash: unknown }>}
 *   out: frontend output (ok, all HIR verified); rejected: frontend diagnostics, or a module's verifyHirSeg diagnostics (code prefixed `HIRVERIFY:`); crash: an exception thrown by the frontend.
 */
export async function compileProgram(o) {
  writeEntryProject(createNodeDriverHost(), o.dir, o.baseTsconfig ?? LITH_TSCONFIG, o.file);
  const session = createFrontendSession(
    { tsconfigPath: join(o.dir, "tsconfig.json"), stdRoot: o.stdRoot },
    { fs: createNodeReadonlyFs(), checker: openChecker(o.dir), cache: o.cache, workers: new InlineSerialWorkerPool(), macros: stdMacroRunner },
    o.options,
  );
  try {
    const out = await session.compile();
    if (!out.ok) return { rejected: out.diagnostics.map((d) => ({ code: d.code, message: d.message, line: d.line })) };
    for (const [, seg] of out.hirModules) {
      const hv = verifyHirSeg(seg);
      if (!hv.ok) return { rejected: hv.diagnostics.map((d) => ({ code: `HIRVERIFY:${d.code}`, message: d.message })) };
    }
    return { out };
  } catch (e) {
    return { crash: e };
  } finally {
    await session.dispose();
  }
}
