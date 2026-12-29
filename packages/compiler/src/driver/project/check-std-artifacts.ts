// One-line hint when a generated file of the std package (written by tools/gen.mjs, not in git) is missing. In a fresh checkout without the generate step, the checker only reports
// `TS2307 Cannot find module 'lith:internal:runtime'` and a list of `[ICE] std module …`, which does not show what to do. The driver checks before it starts a front end session
// and names the command. It does not run the command (generation is an explicit step; gates and builds never write into the source tree silently).

import { PLATFORM_MODULE_TABLE } from "../../fe/spec/module-keys.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";

/** Generated files that compilation must read: the declarations of std internal modules written by `tools/gen.mjs rt` (`lith-modules.d.ts` is only for editors and is not listed). */
const REQUIRED_GENERATED: readonly string[] = ["lith:internal:runtime"];

export const GEN_COMMAND = "node tools/gen.mjs --only rt,dts";

/** Required generated files missing under the std root (paths relative to it); empty if all exist. */
export function missingGeneratedStdFiles(fs: ReadonlyFileSystem, stdRoot: string): string[] {
  const missing: string[] = [];
  for (const specifier of REQUIRED_GENERATED) {
    const rel = PLATFORM_MODULE_TABLE.get(specifier)?.stdRelPath;
    if (rel === undefined) throw new Error(`[ICE] ${specifier} is not in the platform module table or has no stdRelPath`);
    if (!fs.fileExists(`${stdRoot}/${rel}`)) missing.push(rel);
  }
  return missing;
}

/** The one-line hint when files are missing; undefined when none are. */
export function generatedStdHint(fs: ReadonlyFileSystem, stdRoot: string): string | undefined {
  const missing = missingGeneratedStdFiles(fs, stdRoot);
  if (missing.length === 0) return undefined;
  return `missing generated file ${missing.map((m) => `${stdRoot}/${m}`).join(", ")}: run \`${GEN_COMMAND}\` in the lith checkout first (it is not run automatically)`;
}
