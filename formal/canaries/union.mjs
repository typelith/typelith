// Run against the generated module in the disposable compiler tree.
import assert from "node:assert/strict";
import { checkUnionDisjoint } from "../../packages/compiler/src/hir/types/subtype.gen.ts";
import { MEM_OPTIONAL, MEM_READONLY, TypeTable } from "../../packages/compiler/src/hir/types/types.ts";
import { jsonDiscriminant, jsonKind } from "../../packages/compiler/src/fe/passes/t2/serde/json-union.ts";

const t = new TypeTable();
const entry = id => t.getType(id);
const row = (type, flags = 0, name = "kind") => t.internObject({ members: [{ name, type, flags }] });
const a = t.internLitString("a"), b = t.internLitString("b");
const left = row(a, MEM_READONLY), right = row(b), opt = row(a, MEM_OPTIONAL | MEM_READONLY);
const num = t.internNumber(), str = t.internString();
const nums = t.internArray(num), strings = t.internArray(str);
const coarse = (...ids) => checkUnionDisjoint(entry, ids.map(entry), false, undefined);
const tagged = (...ids) => checkUnionDisjoint(entry, ids.map(entry), true, "kind");
const plan = (...ids) => jsonDiscriminant(entry, ids);

assert.equal(coarse(nums, str, left), true);
assert.equal(tagged(left, right), true);
assert.equal(tagged(opt, right), false, "optional discriminant admitted");
assert.equal(coarse(nums, strings), false, "array union split by kind");
assert.equal(tagged(right, opt), false);
assert.equal(tagged(left, right, row(a)), false);
assert.equal(tagged(left, row(b, 0, "other")), false);
assert.equal(tagged(left, row(str)), false);
assert.equal(tagged(row(t.internLitNumber(0)), row(t.internLitNumber(-0))), false);
assert.equal(coarse(a, b), false);
assert.equal(coarse(a, num, str), false);
assert.equal(jsonKind(entry, t.internTuple([])), "array");
assert.deepEqual(plan(right, left), {field: "kind", values: ["b", "a"]});
assert.deepEqual(plan(a, b), {field: undefined, values: ["a", "b"]});
assert.deepEqual(plan(row(a, 0, ""), row(b, 0, "")), {field: "", values: ["a", "b"]});
assert.equal(plan(nums, strings), undefined);
assert.equal(plan(nums, t.internTuple([])), undefined);
assert.equal(plan(opt, right), undefined);
assert.equal(plan(a, str), undefined);
assert.equal(plan(a, b, a), undefined);
