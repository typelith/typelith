// Stage 1 with the runtime of the previous generation, when that has another ABI (docs/toolchain/self-hosting.md): it compiles for the
// runtime of the checkout, so it cannot load the macros that it compiles. Those that the compiler uses are compiled into it instead.
import { join } from "lith:path";
import { realpathSync } from "lith:fs";
import type { CliHost } from "../../compiler/src/driver/cli-host.ts";
import * as ffi from "../../std/macros/ffi.ts";
import * as serde from "../../std/macros/serde.ts";
import { sha256File } from "./cache-inputs.ts";

type Exports = Readonly<Record<string, unknown>>;

export const ownMacros = (stdRoot: string): CliHost["macros"] => {
  const ffiMacros: Exports = { dlopen: ffi.dlopen, fromPointer: ffi.fromPointer, callbackSlot: ffi.callbackSlot };
  const serdeMacros: Exports = {
    decode: serde.decode, safeDecode: serde.safeDecode, encode: serde.encode, codec: serde.codec, parse: serde.parse, stringify: serde.stringify,
  };
  const files = new Map<string, Exports>();
  files.set(realpathSync(join(stdRoot, "macros/ffi.ts")), ffiMacros);
  files.set(realpathSync(join(stdRoot, "macros/serde.ts")), serdeMacros);
  return {
    kind: "in-process",
    load: async (entry) => {
      const file = realpathSync(entry), exports = files.get(file);
      if (exports === undefined) throw new Error(`${entry}: this compiler only builds the compiler, and has no such macro`);
      return { exports, sources: new Map([[file, sha256File(file)]]) };
    },
  };
};
