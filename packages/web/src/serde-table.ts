// The types of the calls of lith:serde in a module as a table, which the browser reads and writes by (modules/serde.ts).
import { HK_PROP, TK_CALL, TK_IDENT, TK_TYPE_ASSERT, makeDefKey, makeModuleKey, type ExprId, type LocalTypeId as Ty, type NodeId } from "@typelith/compiler/macro-sdk";
import { moduleView, type ProgramIndex, type RawDiag, type StdBindEnv, type TreeSeg } from "@typelith/compiler/fe";
import { FORMATS } from "@typelith/std/macros/serde/expand.ts";
import { demandOf } from "@typelith/std/macros/serde/demand.ts";
import { callOf, optionsOf, Unsupported } from "@typelith/std/macros/serde/options.ts";
import { createSerdePlanner } from "@typelith/std/macros/serde/plan.ts";
import { Flag, Kind, type Field, type Group, type PlanNode, type Table } from "@typelith/std/macros/serde/table.ts";

type Span = { start: number; end: number; args: number };
type Site = Span & { op: string; read: number; write: number; methods: number };

const API = makeModuleKey("std", "src/lith/serde-api.ts");

// TIR carries the first token's UTF-8 position. The host supplies the corresponding source
// range from its syntax tree, including the opening parenthesis after any type arguments.
export function exportSerde(file: string, tir: TreeSeg, program: ProgramIndex, env: StdBindEnv,
  range: (pos: number) => Span, diagnostics: RawDiag[]) {
  const { reader, types, unknown, arrayOf } = moduleView(tir, program, env);
  const planner = createSerdePlanner(types, unknown), empty = optionsOf(reader, types);
  const operation = (n: NodeId): string | undefined => {
    const def = reader.is(n, TK_IDENT) || reader.is(n, HK_PROP) ? reader.resolveTargetDef(n as ExprId) : undefined, key = def && types.canonicalDef(def);
    return ["decode", "safeDecode", "encode", "codec"].find(name => key === makeDefKey(API, name));
  };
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
      opts.key.length + ":" + opts.key + types.keyOf(ty);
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
      case "scalar": return [Kind.scalar, p.kind, p.literal ?? null, p.width?.checked ? [p.width.kind, p.width.bits!] : null];
      case "array": return [Kind.array, child(p.element), +p.numeric];
      case "set": return [Kind.set, child(arrayOf(p.element)), 0];
      case "tuple": return [Kind.tuple, p.elements.map((e): [number, number] => [child(e.type), +e.required])];
      case "dict": return [Kind.dict, child(p.value), +p.maySkip];
      case "map": return [Kind.map, child(p.value), p.keys ?? null];
      case "nullable": return [Kind.nullable, add(p.inner, writing, opts), +p.null, +p.undef];
      case "object": return [Kind.object, p.fields.map((f): Field => {
        const method = writing ? "toWire" : "fromWire";
        const converter = f.converted && opts.codecs.get(f.name)!.get(method);
        const type = converter ? planner.converterTypes(reader.typeOf(converter), method, f.type).wire : f.type;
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
  const visitSite = (site: NodeId, op: string): void => {
    const call = callOf(reader, site, op), id = call.type, opts = call.options === undefined ? empty : optionsOf(reader, types, call.options);
    const format = reader.resolveTargetDef(call.format);
    if (format === undefined || !FORMATS.has(types.canonicalDef(format))) {
      const ft = reader.typeOf(call.format);
      planner.requireFormat(ft, types.keyOf(ft));
    }
    const methods = op === "codec" ? demandOf(reader, site) : op === "encode" ? 4 : 1;
    const read = methods & 3 ? add(id, false, opts) : -1;
    const write = methods & 4 && (op !== "codec" || planner.member(reader.typeOf(site), "encode")) ? add(id, true, opts) : -1;
    sites.push({ ...range(reader.posOf(site)), op, read, write, methods });
  };
  const report = (at: NodeId, message: string): void => {
    const pos = Math.max(0, reader.posOf(at));
    diagnostics.push({ code: "TSS0016", message, file, utf8Pos: pos, utf8End: pos });
  };
  const seen = new Set<NodeId>();
  const visit = (node: NodeId, isCallee = false): void => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    const op = operation(node);
    if (op !== undefined && !isCallee) report(node, op + " requires a static type");
    const callee = reader.is(node, TK_CALL) ? reader.readCallee(node) : undefined;
    reader.forEachChild(node, child => { visit(child, child === callee || isCallee && reader.is(node, TK_TYPE_ASSERT)); });
    let target: NodeId | undefined = callee;
    while (target !== undefined && reader.is(target, TK_TYPE_ASSERT)) target = reader.readTypeAssert(target as ExprId);
    const called = target === undefined ? undefined : operation(target);
    if (called === undefined) return;
    try { visitSite(node, called); }
    catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      report(node, "serde: " + error.message);
    }
  };
  for (const root of reader.roots()) visit(root);
  for (let i = 0; i < reader.declCount(); i++) visit(reader.getDecl(i).bodyNode);
  return { file, sites, table };
}
