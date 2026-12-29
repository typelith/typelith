// verifyIncremental's oracle: an incremental round's assembled program against one assembled from the same segments with no history.
// ProgramTypeIds are numbered in allocation order, so types are compared as equivalence classes of (module, LocalTypeId).

import type { ReadableSeg } from "../hir/tree/segment.ts";
import { asGlobalDeclId, asLocalTypeId, type ModuleKey, type ProgramTypeId } from "../hir/ids.ts";
import type { AssembledProgram } from "./assemble/program.ts";

export interface AssemblyView {
  /** After reachability: carries its definitions, roots, overloads and shadow writes. */
  readonly program: AssembledProgram;
  readonly executed: ReadonlySet<ModuleKey> | undefined;
}

/** The first difference in program facts, or undefined when the two are equivalent. */
export function assemblyDivergence(segments: ReadonlyMap<ModuleKey, ReadableSeg>, incremental: AssemblyView, fresh: AssemblyView): string | undefined {
  const a = incremental.program;
  const b = fresh.program;
  const roots = (p: AssembledProgram): string[] | undefined => p.reachableRoots && [...p.reachableRoots].map(([mod, nodes]) => `${mod}: ${nodes.join(",")}`);
  return listDivergence("entryModules", a.entryModules, b.entryModules)
    ?? listDivergence("initOrder", a.initOrder, b.initOrder)
    ?? listDivergence("entryInitOrders", a.entryInitOrders.map((o) => o.join(" ")), b.entryInitOrders.map((o) => o.join(" ")))
    ?? typeDivergence(segments, a, b)
    ?? listDivergence("decls", declRows(a), declRows(b))
    ?? listDivergence("classes", classRows(a), classRows(b))
    ?? listDivergence("reachableDefs", sorted(a.reachableDefs), sorted(b.reachableDefs))
    ?? listDivergence("reachableRoots", sorted(roots(a)), sorted(roots(b)))
    ?? listDivergence("executedModules", sorted(incremental.executed), sorted(fresh.executed))
    ?? listDivergence("overloads", sorted(a.overloads.map(overloadRow)), sorted(b.overloads.map(overloadRow)))
    ?? listDivergence("shadowWrites", sorted(a.shadowWrites), sorted(b.shadowWrites))
    ?? listDivergence("shadowWritesNumeric", [String(a.shadowWritesNumeric)], [String(b.shadowWritesNumeric)]);
}

/** Declaration ids are numbered in assembly order: rows name declarations by key instead. */
function byKey(p: AssembledProgram): (key: string, value: unknown) => unknown {
  return (key, value) => typeof value === "number" && /(?:^id|declid|ownerid)$/i.test(key) ? p.decls.getDecl(asGlobalDeclId(value))?.defKey : value;
}

function declRows(p: AssembledProgram): string[] {
  const rows: string[] = [];
  for (let id = 1; id <= p.decls.size; id++) rows.push(JSON.stringify(p.decls.getDecl(asGlobalDeclId(id)), byKey(p))!);
  return rows.sort();
}

function classRows(p: AssembledProgram): string[] {
  return p.classes.allClasses().map((c) => JSON.stringify(c, byKey(p))!).sort();
}

function overloadRow(o: AssembledProgram["overloads"][number]): string {
  return `${o.caller}#${o.node} ${o.base} ${o.key} ${o.signature}`;
}

function sorted(items: Iterable<string> | undefined): readonly string[] | undefined {
  return items && [...items].sort();
}

function listDivergence(what: string, a: readonly string[] | undefined, b: readonly string[] | undefined): string | undefined {
  if (a === undefined || b === undefined) return a === b ? undefined : `${what}: ${a === undefined ? "absent" : "present"} vs ${b === undefined ? "absent" : "present"}`;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) return `${what}[${i}]: ${a[i] ?? "(end)"} vs ${b[i] ?? "(end)"}`;
  }
  return undefined;
}

/** Two types are one class in the incremental pool exactly when they are in the fresh one. */
function typeDivergence(segments: ReadonlyMap<ModuleKey, ReadableSeg>, a: AssembledProgram, b: AssembledProgram): string | undefined {
  const toFresh = new Map<ProgramTypeId, ProgramTypeId>(); // detour-ok: the class bijection under test
  const toIncremental = new Map<ProgramTypeId, ProgramTypeId>(); // detour-ok: its inverse
  for (const mod of b.initOrder) {
    const count = segments.get(mod)?.types.size ?? 0;
    for (let i = 1; i <= count; i++) {
      const x = a.types.toGlobalType(mod, asLocalTypeId(i));
      const y = b.types.toGlobalType(mod, asLocalTypeId(i));
      const known = toFresh.get(x);
      const back = toIncremental.get(y);
      if ((known ?? y) !== y) return `types: ${mod}#${i} is merged with a type it differs from`;
      if ((back ?? x) !== x) return `types: ${mod}#${i} is split from an equal type`;
      if (known === undefined) toFresh.set(x, y);
      if (back === undefined) toIncremental.set(y, x);
    }
  }
  return undefined;
}
