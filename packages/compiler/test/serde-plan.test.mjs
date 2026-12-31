import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { StdIndex } from "../src/fe/assemble/stdlib.ts";
import { optionsOf } from "../../std/macros/serde/options.ts";
import { createSerdePlanner } from "../../std/macros/serde/plan.ts";
import { MacroTypeQueries } from "../src/fe/passes/t2/t2-macro.ts";
import { createTirFinalizeCtx } from "../src/hir/macro/macro-api.ts";
import { createHirEditor } from "../src/hir/tree/ops.ts";
import { WorkSeg } from "../src/hir/tree/segment.ts";
import { compileSource } from "./support/front-end.mjs";

async function sample(source) {
  const { tirModules } = await compileSource(source);
  const w = WorkSeg.fromTir(tirModules.get("demo:main.ts"));
  const env = { libModules: new Set(["std:lib/lib.es2015.collection.d.ts"]), index: StdIndex.empty() };
  const resolver = new MacroTypeQueries(w, assembleProgramIndex(tirModules), () => {}, env).asExternalResolver(w.types);
  const { reader, types } = createTirFinalizeCtx({ work: w, collections: [], typeTable: w.types, resolver });
  const any = w.types.internUnknown();
  const plan = createSerdePlanner(types, any);
  const deferred = createSerdePlanner(types, any, "deferred");
  const decl = Array.from({ length: w.declCount }, (_, i) => w.getDecl(i)).find(d => d.declPath === "sample");
  const ids = w.types.getType(decl.typeId).signatures[0].params.map(p => p.type);
  const e = createHirEditor(w);
  const prop = (name, value) => e.objProp(w.internStr(name), value, any);
  const rename = (name, wire) => optionsOf(reader, types, e.objectLit(any, [
    prop("rename", e.objectLit(any, [prop(name, e.litStr(w.types.internString(), wire))])),
  ]));
  return { plan, deferred, ids, empty: optionsOf(reader, types), rename };
}

test("a missing optional key is omitted, a required key allowing undefined is retained", async () => {
  const { plan, deferred, ids: [row], rename } = await sample(`
    interface Row { id: number; note?: string; value: number | undefined }
    export function sample(row: Row) {}
  `);
  const opts = rename("id", "key");
  const read = plan.readPlan(row, opts);
  assert.equal(read.tag, "object");
  assert.deepEqual(read.fields.map(f => [f.name, f.wire, f.required, f.omit]), [
    ["id", "key", true, false], ["note", "note", false, true], ["value", "value", false, false],
  ]);
  assert.deepEqual(read.reserved, ["id"]);
  assert.equal(read.fields[0].expected, "number");
  const write = plan.writePlan(row, opts);
  assert.deepEqual(write.fields.map(f => [f.wire, f.omit]), [["key", false], ["note", true], ["value", true]]);
  assert.deepEqual(write.reserved, ["id", "note", "value", "key"]);
  const collision = rename("value", "id");
  assert.throws(() => plan.readPlan(row, collision), { message: "duplicate wire key" });
  assert.equal(deferred.readPlan(row, collision).layoutError, "duplicate wire key");
  assert.equal(deferred.writePlan(row, collision).fields[2].error, "duplicate wire key id");
});

test("tagged and literal unions keep discriminants aligned with their arm ids", async () => {
  const { plan, deferred, ids: [event, mode, lists], empty, rename } = await sample(`
    type EventRow = { kind: "add"; n: number } | { kind: "drop"; s: string };
    export function sample(event: EventRow, mode: "fast" | "safe", lists: number[] | string[]) {}
  `);
  const opts = rename("kind", "op");
  const read = plan.readPlan(event, opts);
  assert.deepEqual(structuredClone(read), read);
  assert.equal(read.expected, "object");
  const [objects] = read.groups;
  const disc = objects.discriminant;
  assert.equal(disc.field, "kind");
  assert.equal(disc.wire, "op");
  assert.deepEqual([...disc.values].sort(), ["add", "drop"]);
  const [written] = plan.writePlan(event, opts).groups;
  assert.deepEqual(written.arms, objects.arms);
  assert.deepEqual(written.discriminant, { field: "kind", values: disc.values });
  const [group] = deferred.readPlan(event, opts).groups;
  assert.equal(group.discriminant, undefined);
  assert.deepEqual(deferred.readDiscriminant(group, opts), disc);
  assert.deepEqual(deferred.writeDiscriminant(deferred.writePlan(event, opts).groups[0].arms, opts), written.discriminant);
  objects.arms.forEach((arm, i) => {
    const tag = plan.writePlan(arm, opts, disc.field).fields.find(f => f.selected);
    assert.equal(tag.wire, "op");
    assert.equal(plan.readPlan(tag.type, empty).literal, disc.values[i]);
  });
  const [strings] = plan.readPlan(mode, empty).groups;
  const literals = strings.discriminant;
  assert.equal(literals.field, undefined);
  assert.deepEqual([...literals.values].sort(), ["fast", "safe"]);
  assert.deepEqual(plan.writePlan(mode, empty).groups[0].literals, literals.values);
  assert.deepEqual(plan.writePlan(lists, empty).groups[0].elementTags.sort(), [3, 5]);
});

test("literal Map keys, recursive children and named members alongside a string index", async () => {
  const { plan, ids: [map, tree, dict], empty } = await sample(`
    interface Tree { children: Tree[] }
    interface Open { label: string; [k: string]: string }
    export function sample(map: Map<"p" | "q", number>, tree: Tree, dict: Open) {}
  `);
  for (const make of [plan.readPlan, plan.writePlan]) {
    const keyed = make(map, empty);
    assert.equal(keyed.tag, "map");
    assert.deepEqual([...keyed.keys].sort(), ["p", "q"]);
    assert.equal(make(keyed.value, empty).kind, "number");
    const child = make(tree, empty).fields[0].type;
    assert.equal(typeof child, "number");
    assert.equal(make(child, empty).element, tree);
    const open = make(dict, empty);
    assert.equal(open.tag, "object");
    assert.deepEqual(open.fields.map(f => f.name), ["label"]);
    assert.equal(make(open.index, empty).kind, "string");
    if (make === plan.readPlan) assert.equal(open.typedIndex, true);
  }
});
