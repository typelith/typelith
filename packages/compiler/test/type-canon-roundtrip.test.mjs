import { it } from "node:test";
import assert from "node:assert/strict";
import { compareCanonKeys } from "../src/hir/types/canon-key-run.ts";
import { writeTypeEntryWords } from "../src/hir/wire/type-wire.ts";
import { LIT_STRING, TYPE_WORDS_MAGIC, TypeTable, TY_ARRAY, TY_BOOLEAN, TY_FUNC, TY_INTERSECTION, TY_LIT, TY_OBJECT, TY_STRING, TY_UNDEFINED, TY_UNION } from "../src/hir/types/types.ts";
import { compileSource } from "./support/front-end.mjs";

for (const [name, source, tags] of [
  ["literal", 'export function f(x: "a" | "d") { return x; }', [TY_LIT, TY_LIT]],
  ["object", "export function f(x: { a: string } | { d: number }) { return x; }", [TY_OBJECT, TY_OBJECT]],
  ["overload", `type A = { (x: number): number; (x: string): string };
    type D = { (x: number): string; (x: string): number };
    export function f(x: A | D) { return x; }`, [TY_FUNC, TY_FUNC]],
  ["recursive", "type Tree = string | Tree[]; export function f(x: Tree) { return x; }", [TY_STRING, TY_ARRAY]],
  ["mutually recursive", `type Left = { a: Right } | { b: Left };
    type Right = { c: Left } | { d: Right };
    export function f(x: Left, y: Right) { return x; }`, [TY_OBJECT, TY_OBJECT]],
  ["intersection", "export function f<T>(x: T & string) { return x; }", null],
]) {
  it(`the checker SEC_TYPES reuses the ${name} id in reverse order`, async (t) => {
    const out = await compileSource(source, {});
    assert.ok(out.ok, JSON.stringify(out.diagnostics));
    const types = [...out.tirModules].find(([m]) => m.endsWith("main.ts"))[1].types;
    const size = types.size;
    let checked = 0;
    for (let id = 1; id <= size; id++) {
      const e = types.getType(id);
      if (e.tag !== (tags ? TY_UNION : TY_INTERSECTION)) continue;
      const kinds = e.members.map(m => types.getType(m).tag);
      if (tags && kinds.join() !== tags.join()) continue;
      checked++;
      const reversed = e.members.toReversed();
      assert.equal(tags ? types.internUnion(reversed) : types.internIntersection(reversed), id);
    }
    assert.equal(checked, name === "mutually recursive" ? 2 : 1, JSON.stringify(Array.from({ length: size }, (_, i) => types.getType(i + 1))));
    assert.equal(types.size, size);
  });
}

it("matches fixed CanonHash64 vectors including a surrogate pair and a recursive quotient", () => {
  const table = new TypeTable();
  const slot = table.reserveSlot();
  const arr = table.internArray(slot);
  table.fillSlot(slot, { tag: TY_UNION, members: [arr, table.internString()] });
  for (const [id, hi, lo] of [
    [table.internLitString("a"), 298981145, 2099098807],
    [table.internLitString("d"), 3992278978, 96880477],
    [table.internLitString("a\0😀"), 760081643, 548920781],
    [slot, 1945405246, 1652076725],
  ]) {
    table.canonKeyOf(id);
    assert.deepEqual(table.cachedCanonKey(id).hash, { hi, lo });
  }
});

it("resolves forced fingerprint collisions by UTF-16 labels, words and child keys", () => {
  const table = new TypeTable();
  const key = id => {
    table.canonKeyOf(id);
    return table.cachedCanonKey(id);
  };
  const a = table.internLitString("𐀀");
  const b = table.internLitString("\ue000");
  for (const [x, y] of [
    [key(a), key(b)],
    [key(table.internLitBoolean(false)), key(table.internLitBoolean(true))],
    [key(table.internArray(a)), key(table.internArray(b))],
  ]) {
    const collision = { ...y, hash: x.hash };
    assert.notEqual(compareCanonKeys(x, collision), 0);
    assert.equal(Math.sign(compareCanonKeys(x, collision)), -Math.sign(compareCanonKeys(collision, x)));
  }
  assert.ok(compareCanonKeys(key(a), { ...key(b), hash: key(a).hash }) < 0);
});

it("settles the sets of a table as the checker wrote it", () => {
  const strings = ["", "n", "b", "a"];
  const table = (...entries) => {
    const payload = entries.flat();
    return TypeTable.fromChecker(Int32Array.of(TYPE_WORDS_MAGIC, 0, entries.length, payload.length, ...payload), (id) => strings[id]);
  };
  const words = (entry) => { const w = []; writeTypeEntryWords({ push: (x) => w.push(x) }, entry, (s) => strings.indexOf(s)); return w; };
  const object = (type) => words({ tag: TY_OBJECT, members: [{ name: "n", type, flags: 0, sym: 0 }], callSignatures: [], constructSignatures: [], flags: 0 });
  const lit = (value) => words({ tag: TY_LIT, lit: { kind: LIT_STRING, value } });

  // Only the order changes: the canonical one, whatever the order of the entries
  const orders = [["a", "b"], ["b", "a"]].map(([x, y]) => {
    const t = table(lit(x), lit(y), [TY_UNION, 2, 1, 2]);
    assert.equal(t.size, 3);
    return t.getType(3).members.map((m) => t.getType(m).lit.value).join();
  });
  assert.equal(orders[0], orders[1]);

  // `boolean` stays the entry it is
  const optional = table(words({ tag: TY_BOOLEAN }), words({ tag: TY_UNDEFINED }), [TY_UNION, 2, 1, 2]);
  assert.equal(optional.size, 3);
  assert.deepEqual(optional.getType(3).members.toSorted(), [1, 2]);

  // type U = { n: U } | { n: V }; type V = { n: U } | { n: V }: the members are one type, so U and V are the first of them
  for (const set of [TY_UNION, TY_INTERSECTION]) {
    const t = table(object(3), object(4), [set, 2, 1, 2], [set, 2, 1, 2]);
    assert.equal(t.getType(3).tag, TY_OBJECT);
    assert.deepEqual(t.getType(3), t.getType(4));
  }
});
