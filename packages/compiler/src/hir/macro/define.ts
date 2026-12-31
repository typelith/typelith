// How a macro is written: an exported constant of a file that is imported `with { type: "macro" }`.
import type { TirFinalizeContext, TirMacroContext } from "./macro-api.ts";

/** The declaration path that stands for everything a module exports: every export of a macro file is a macro. */
export const EVERY_EXPORT = "*";

type Expand = (ctx: TirMacroContext) => void;
type Finalize = (ctx: TirFinalizeContext) => void;
const macros = new WeakMap<object, Expand>(), finalizers = new WeakMap<object, Finalize>();

/**
 * A macro with the signature F: `export const decode = defineMacro<<T>(text: string) => T>(ctx => { … })`. The checker types its calls by F,
 * and the compiler runs `expand` for each of them, which has to replace the call.
 */
export function defineMacro<F extends object>(expand: Expand): F {
  const macro = (): never => { throw new Error("a macro runs only in the compiler"); };
  macros.set(macro, expand);
  return macro as unknown as F;
}

/** The name of the export of a macro file that is no macro. */
export const FINALIZE = "finalize";
/**
 * `export const finalize = defineFinalize(ctx => { … })`: runs once for a program that has the macro file, after all expansions. It writes
 * a module of the program from what they collected (`ctx.emitCollection`).
 */
export function defineFinalize(run: Finalize): object {
  const key = {};
  finalizers.set(key, run);
  return key;
}

/** What an exported constant of a macro file does. */
export const macroDefinition = (name: string, value: unknown): Expand => made(macros, value, `"${name}" is exported by a macro file and is not made by defineMacro`);
export const finalizeDefinition = (value: unknown): Finalize => made(finalizers, value, `"${FINALIZE}" of a macro file is made by defineFinalize`);
function made<T>(all: WeakMap<object, T>, value: unknown, problem: string): T {
  const found = typeof value === "object" && value !== null || typeof value === "function" ? all.get(value) : undefined;
  if (found === undefined) throw new Error(problem);
  return found;
}
