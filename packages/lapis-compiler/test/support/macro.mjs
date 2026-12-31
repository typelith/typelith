// The macros of lith-macro.ts as functions of a context. All of them expand with one function, which goes by the site.
import { finalizeDefinition, macroDefinition } from "../../../compiler/src/hir/macro/define.ts";
import * as macros from "../../dist/lapis-compiler/src/lith-macro.js";

export const macrosOf = (module) => ({ macro: macroDefinition("signal", module.signal), finalize: finalizeDefinition(module.finalize) });
export const { macro, finalize } = macrosOf(macros);
