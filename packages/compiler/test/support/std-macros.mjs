// The macros of the standard library for tests that run the front end in process. `lith build` compiles them; here they are loaded as the Node host does.
import { fileURLToPath } from "node:url";
import { fileEntry, macroRunnerOf } from "../../src/fe/macro-worker.ts";
import { loadNodeTypedMacro } from "../../../host-node/src/typed-macro.mjs";

const load = async (name) => fileEntry(`std:macros/${name}.ts`, (await loadNodeTypedMacro(fileURLToPath(new URL(`../../../std/macros/${name}.ts`, import.meta.url)))).exports);
export const STD_MACROS = await Promise.all(["serde", "ffi", "quickjs"].map(load));
export const stdMacroRunner = macroRunnerOf(STD_MACROS);
/** A runner that also has `handlers`, by the key of the function that each stands for; `macroRegistry` names those to the session. */
export function withStdMacros(handlers) {
  const own = new Map(Object.entries(handlers));
  return { macros: macroRunnerOf([...STD_MACROS, { name: "test", macros: own }]), macroRegistry: new Set(own.keys()) };
}
