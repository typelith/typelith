// Stage 1 with the runtime of the previous generation, when that has another ABI (docs/toolchain/self-hosting.md): it compiles for the
// runtime of the checkout, so it cannot load the macros that it compiles. Those that the compiler uses are compiled into it instead.
// The macro files themselves cannot be imported here: a program that is not made of macros sees only their types.
import { join } from "lith:path";
import { realpathSync } from "lith:fs";
import type { CliHost } from "../../compiler/src/driver/cli-host.ts";
import { defineMacro } from "../../compiler/src/hir/macro/define.ts";
import { calls as ffi } from "../../std/macros/ffi/expand.ts";
import { calls as serde } from "../../std/macros/serde/calls.ts";
import { sha256File } from "./cache-inputs.ts";

type Exports = Readonly<Record<string, unknown>>;

export const ownMacros = (stdRoot: string): CliHost["macros"] => {
  const macros = (calls: Readonly<Record<string, Parameters<typeof defineMacro>[0]>>): Exports => {
    const exports: Record<string, unknown> = {};
    for (const name of Object.keys(calls)) exports[name] = defineMacro(calls[name]!);
    return exports;
  };
  const at = (name: string): string => realpathSync(join(stdRoot, "macros", name));
  const files = new Map<string, Exports>([[at("ffi.ts"), macros(ffi)], [at("serde.ts"), macros(serde)]]);
  return {
    kind: "in-process",
    load: async (entry) => {
      const file = realpathSync(entry), exports = files.get(file);
      if (exports === undefined) throw new Error(`${entry}: this compiler only builds the compiler, and has no such macro`);
      return { exports, sources: new Map([[file, sha256File(file)]]) };
    },
  };
};
