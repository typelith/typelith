// @typelith/compiler/fe public barrel:
// re-exports the base contracts, the five host seams of FrontendHost, UTF-8 diagnostic location, spec (ProjectSpec / ModuleKey /
// platform module table / required options), the client of the checker, declHash early-cutoff planning,
// assemble (AssembledProgram shared skeleton), the single-pass Worker pipeline (t2..t6 + compileModuleTirToHir) and FrontendSession.
// No node:* dependency, no TS enum, no mutable module state.

export * from "./base.ts";
export * from "./diag.ts";
export * from "./host.ts";

export * from "./spec/module-keys.ts";
export * from "./spec/required-options.ts";

export * from "./checker/snapshot-client.ts";
export * from "./plan.ts";

export * from "./assemble/decls.ts";
export * from "./assemble/collections.ts";
export * from "./assemble/classes.ts";
export * from "./assemble/types-canon.ts";
export * from "./assemble/program.ts";

export * from "./passes/t2/t2-macro.ts";
export * from "./passes/t3-normalize.ts";
export * from "./passes/t4/t4-ops-chain.ts";
export * from "./passes/t4/t4-patterns.ts";
export * from "./passes/t4/t4-loops.ts";
export * from "./passes/t5/t5-libbind.ts";
export * from "./passes/t5/t5-calls.ts";
export * from "./passes/t6/t6-classes.ts";
export * from "./passes/t6/t6-closures.ts";
export * from "./worker/compile-module.ts";

export * from "./session.ts";
export * from "./session-graph.ts";
export * from "./session-types.ts";
export type { StdBindEnv } from "./passes/t5/t5-stdbind.ts";
export type { TreeSeg } from "../hir/tree/segment.ts";
