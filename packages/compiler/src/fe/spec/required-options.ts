// @typelith/compiler/fe required checker options: with a tsconfig.json they are asserted at startup (missing or false reports TSS0003); without one they are the built-in default configuration.
// No node:* dependency, no mutable module state.

import type { RawDiag } from "../base.ts";
import type { ParsedConfig } from "./module-keys.ts";

/**
 * Soundness of the subset and the M3 optimizations assume these checker options.
 * The front end does not switch them on in memory for the user: with a tsconfig.json each is asserted `true`, else TSS0003;
 * only single-file scripts without tsconfig.json use `defaultCompilerOptions()` (same table).
 * `@typelith/tsconfig` (packages/tsconfig/tsconfig.json) matches this table item by item; a unit test checks it.
 */
export interface RequiredCheckerOption {
  readonly name: string;
  readonly enforced: boolean;
}

export const LITH_REQUIRED_CHECKER_OPTIONS: readonly RequiredCheckerOption[] = [
  { name: "strict", enforced: true },
  { name: "exactOptionalPropertyTypes", enforced: true },
  { name: "noUncheckedIndexedAccess", enforced: true },
  { name: "noImplicitReturns", enforced: true },
  { name: "noImplicitOverride", enforced: true },
  { name: "useDefineForClassFields", enforced: true },
  { name: "isolatedModules", enforced: true },
  { name: "verbatimModuleSyntax", enforced: true },
];

/** Member options enabled by `strict: true`: an explicit `false` weakens `strict` and also reports TSS0003. */
export const STRICT_FAMILY_OPTIONS: readonly string[] = [
  "alwaysStrict",
  "noImplicitAny",
  "noImplicitThis",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "useUnknownInCatchVariables",
];

export const LITH_TSCONFIG_PACKAGE = "@typelith/tsconfig";

/** Names of the currently asserted required options (table order). */
export function enforcedCheckerOptions(): readonly string[] {
  const out: string[] = [];
  for (const o of LITH_REQUIRED_CHECKER_OPTIONS) if (o.enforced) out.push(o.name);
  return out;
}

/** Built-in default compile options without tsconfig.json (only the required options, all true). */
export function defaultCompilerOptions(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of enforcedCheckerOptions()) out[name] = true;
  return out;
}

/**
 * Startup assertion: after the checker merges the `extends` chain, the required options must be `true` and the `strict` members must not be `false`.
 * The diagnostic goes to the entry tsconfig.json: at the option if that file writes it, else at `extends` (the value comes from a base config) or `compilerOptions`, else the file start
 * (positions are property name ranges from the checker, lithConfig). No diagnostic is added when the config itself already has errors.
 */
export function checkRequiredCompilerOptions(config: ParsedConfig): RawDiag[] {
  const options = config.options;
  if (config.errors.length > 0) return [];
  if (options === undefined) {
    return config.configFile === "" ? [] : [{ code: "TSS0003", message: "the checker resolved no compiler options for this configuration file.", file: config.configFile, utf8Pos: 0, utf8End: 0 }];
  }
  const at = (name: string): { readonly utf8Pos: number; readonly utf8End: number } => {
    const specKey: string = `compilerOptions.${name}`;
    const span = config.spans[specKey] ?? config.spans["extends"] ?? config.spans["compilerOptions"];
    return span === undefined ? { utf8Pos: 0, utf8End: 0 } : { utf8Pos: span[0], utf8End: span[1] };
  };
  const hint = `set it in tsconfig.json or add "extends": "${LITH_TSCONFIG_PACKAGE}"`;
  const diags: RawDiag[] = [];
  for (const name of enforcedCheckerOptions()) {
    const v = options[name];
    if (v === true) continue;
    const state = v === undefined || v === null ? "is not set" : `is ${JSON.stringify(v)}`;
    diags.push({
      code: "TSS0003",
      message: `lith requires the compiler option '${name}: true' (it ${state}); ${hint}.`,
      file: config.configFile,
      ...at(name),
    });
  }
  for (const name of STRICT_FAMILY_OPTIONS) {
    const v = options[name];
    if (v === undefined || v === null || v === true) continue;
    diags.push({
      code: "TSS0003",
      message: `lith requires the compiler option '${name}' not to weaken 'strict' (it is ${JSON.stringify(v)}); remove it or set it to true.`,
      file: config.configFile,
      ...at(name),
    });
  }
  return diags;
}
