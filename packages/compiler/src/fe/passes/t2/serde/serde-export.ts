import { makeModuleKey, splitDefKey, type LocalTypeId as Ty, type NodeId } from "../../../../hir/ids.ts";
import { WorkSeg, type TreeSeg } from "../../../../hir/tree/segment.ts";
import { LocalProgramTypeContext, type ProgramIndex } from "../../../assemble/program.ts";
import type { RawDiag } from "../../../base.ts";
import { optionsOf, Unsupported } from "./serde-options.ts";
import { createSerdePlanner } from "./serde-plan.ts";
import { Flag, Kind, type Field, type Group, type PlanNode, type Table } from "./serde-table.ts";
import { resolveExprTargetDef } from "../t2-macro.ts";
import { visitSerdeSites } from "./t2-serde.ts";
import type { StdBindEnv } from "../../t5/t5-stdbind.ts";

type Span = { start: number; end: number; args: number };
type Site = Span & { op: string; read: number; write: number; methods: number };

// TIR carries the first token's UTF-8 position. The host supplies the corresponding source
// range from its syntax tree, including the opening parenthesis after any type arguments.
export function exportSerde(file: string, tir: TreeSeg, program: ProgramIndex, env: StdBindEnv,
  range: (pos: number) => Span, diagnostics: RawDiag[]) {
  const w = WorkSeg.fromTir(tir);
  const t = w.types;
  const ctx = new LocalProgramTypeContext(program, t, undefined, w);
  const planner = createSerdePlanner(t, ctx, env, t.internUnknown());
  const resolve = (n: NodeId) => resolveExprTargetDef(w, program, n)?.canonicalDefKey;
  const empty = optionsOf(w);
  const sites: Site[] = [];
  const table: Table = [[], []];
  const [names, nodes] = table;
  const strings = new Map<string, number>();
  function name(s: string | undefined) {
    if (s === undefined) return -1;
    if (!strings.has(s)) strings.set(s, names.push(s) - 1);
    return strings.get(s)!;
  }

  const memo = new Map<string, number>();
  function add(ty: Ty, writing: boolean, opts = empty, disc?: string): number {
    const key = (writing ? "w" : "r") + (disc === undefined ? "-" : disc.length + ":" + disc) +
      opts.key.length + ":" + opts.key + t.canonKeyOf(ty);
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const i = nodes.length;
    memo.set(key, i);
    nodes.length++;
    try { nodes[i] = lower(ty, writing, opts, disc); }
    catch (error) {
      // No cycle through an unfinished parent can be reused by the next site.
      for (const [k, index] of memo) if (index >= i) memo.delete(k);
      nodes.length = i;
      throw error;
    }
    return i;
  }
  function lower(ty: Ty, writing: boolean, opts: typeof empty, disc?: string): PlanNode {
    const child = (id: Ty) => add(id, writing);
    const p = writing ? planner.writePlan(ty, opts, disc) : planner.readPlan(ty, opts);
    switch (p.tag) {
      case "error": throw new Unsupported(p.error);
      case "any": case "bytes": case "url": return [Kind[p.tag]];
      case "temporal": return [Kind.temporal, p.factory];
      case "scalar": return [Kind.scalar, p.kind, p.literal ?? null];
      case "array": return [Kind.array, child(p.element), +p.numeric];
      case "set": return [Kind.set, child(t.internArray(p.element)), 0];
      case "tuple": return [Kind.tuple, p.elements.map((e): [number, number] => [child(e.type), +e.required])];
      case "dict": return [Kind.dict, child(p.value), +p.maySkip];
      case "map": return [Kind.map, child(p.value), p.keys ?? null];
      case "nullable": return [Kind.nullable, add(p.inner, writing, opts), +p.null, +p.undef];
      case "object": return [Kind.object, p.fields.map((f): Field => {
        const method = writing ? "toWire" : "fromWire";
        const converter = f.converted && opts.codecs.get(f.name)!.get(method);
        const type = converter ? planner.converterTypes(w.typeOf(converter), method, f.type).wire : f.type;
        const flags = (f.omit ? Flag.omit : 0) | (f.skip ? Flag.skip : 0) | (f.defaulted ? Flag.defaulted : 0) |
          (f.converted ? Flag.converted : 0) | (f.selected ? Flag.selected : 0);
        return [name(f.name), f.skip ? -1 : child(type), flags, name(f.wire), f.required ? name(f.expected) : -1];
      }), p.unknown, p.index === undefined ? -1 : child(p.index), p.reserved.map(name), p.count, +p.maySkip];
      case "union":
        if ("expected" in p) return [Kind.union, p.groups.map((g): Group => [
          g.code, g.arms.map(a => add(a, false, opts)), name(g.discriminant?.wire), g.discriminant?.values ?? null,
        ]), p.expected, 0];
        return [Kind.union, p.groups.map((g): Group => [
          g.code, g.arms.map(a => add(a, true, opts, g.discriminant?.field)), name(g.discriminant?.field),
          g.discriminant?.values ?? g.elementTags ?? g.literals ?? null,
        ]), "", +p.undef];
    }
  }
  visitSerdeSites(w, env, planner, empty, diagnostics, file, resolve, true, (site, id, opts, op, _global, arg, demand) => {
    const format = arg(0), formatDef = resolve(format);
    if (!formatDef || splitDefKey(formatDef).moduleKey !== makeModuleKey("std", "src/lith/serde-api.ts")) {
      const ft = w.typeOf(format);
      planner.requireFormat(ft, t.canonKeyOf(ft));
    }
    const methods = op === "codec" ? demand : op === "encode" ? 4 : 1;
    const read = methods & 3 ? add(id, false, opts) : -1;
    const write = methods & 4 && (op !== "codec" || planner.member(w.typeOf(site), "encode")) ? add(id, true, opts) : -1;
    sites.push({ ...range(w.posOf(site)), op, read, write, methods });
  });
  return { file, sites, table };
}
