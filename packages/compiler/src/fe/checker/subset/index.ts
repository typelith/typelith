// The source-level check of the subset, the first line of defence. It looks at the syntax tree and the checker before any TIR is
// written: a module that it rejects gets the diagnostics of the rules instead of TIR.
import { isDeclarationFile, nodeFlags, type Checker, type Node } from "../checker.gen.ts";
import * as q from "lith:native:checker";
import { NF_JsonFile } from "../flags.gen.ts";
import { Tree, type ModuleParams, type RawDiag } from "../nodes.ts";
import { callRules } from "./calls.ts";
import { Subset } from "./context.ts";
import { flowRules } from "./flow.ts";
import { jsonFileRules } from "./json.ts";
import { receiverRules } from "./receivers.ts";
import { isPrivilegedStd, reservedName, syntaxRules } from "./syntax.ts";
import { typeRules } from "./types.ts";

/** What is outside the subset in one module; empty when it is inside. */
export function checkSubset(c: Checker, file: Node, params: ModuleParams): readonly RawDiag[] {
  const internals = q.sourceSlice(file, 0, Math.min(200, q.end(file))).trimStart().startsWith("// @lith-internals");
  const s = new Subset(c, file, params, params.role !== "" && params.role !== "user" || internals);
  if (nodeFlags(file) & NF_JsonFile) {
    jsonFileRules(s, file);
    return s.found;
  }
  const reserved = !isPrivilegedStd(s);
  // A declaration file has nothing that runs, but it declares names.
  const declares = isDeclarationFile(file);
  if (params.role === "macro" || declares && !reserved) return s.found;
  const tree = new Tree(file);
  for (let i = 0; i < tree.count; i++) {
    const n = tree.node(i);
    if (reserved) reservedName(s, n);
    if (declares) continue;
    syntaxRules(s, n);
    typeRules(s, n);
    flowRules(s, n);
    callRules(s, n);
    receiverRules(s, n);
  }
  return s.found;
}
