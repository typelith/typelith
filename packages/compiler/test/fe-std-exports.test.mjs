import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleDecls } from "../src/fe/assemble/decls.ts";
import { StdIndex, libMemberName, libOwnersOfType } from "../src/fe/assemble/stdlib.ts";
import { NO_TYPE } from "../src/hir/ids.ts";
import { DECL_FUNC, WorkSeg } from "../src/hir/tree/segment.ts";
import { LIT_NUMBER, LIT_STRING, TypeTable } from "../src/hir/types/types.ts";
import { makeDefKey } from "../src/hir/ids.ts";

test("public std aliases identify canonical implementations, roles and well-known symbols", () => {
  const std = WorkSeg.createEmpty("std:src/impl.ts");
  const app = WorkSeg.createEmpty("app:main.ts");
  const f = std.addDecl("convert", "convert", DECL_FUNC, NO_TYPE);
  for (const name of ["__lib_Number", "__lib_call_Number", "__lib_new_Array", "__lib_Intl$NumberFormat",
    "__lib_Array$prototype$map", "__lib_Array$prototype$$iterator", "__rt_iterOpen", "__rt_value_Array$prototype$join"]) std.addExport(name, f);
  app.addExport("__lib_injected", app.addDecl("user", "user", DECL_FUNC, NO_TYPE));
  const files = new Map([[std.moduleKey, "/std/src/impl.ts"], [app.moduleKey, "/app/main.ts"]]);
  const index = StdIndex.fromExports(assembleDecls([std, app]).decls, files);
  assert.deepEqual([...index.lib.keys()].sort(), ["Array new", "Array.prototype.@@iterator", "Array.prototype.map",
    "Intl.NumberFormat", "Number", "Number call"]);
  assert.deepEqual(index.lang.get("iterOpen"), { def: "std:src/impl.ts#convert", kind: "function", file: "/std/src/impl.ts" });
  assert.deepEqual(index.methodValueLang.get("Array.prototype.join"), { def: "std:src/impl.ts#convert", kind: "function", file: "/std/src/impl.ts" });
  assert.deepEqual(index.methodValuesForMember("join").map((t) => t.def), ["std:src/impl.ts#convert"]);
  assert.deepEqual(StdIndex.fromWire(index.toWire()).methodValueLang.get("Array.prototype.join"), index.methodValueLang.get("Array.prototype.join"));
  const impl = { def: "std:src/impl.ts#convert", kind: "function", file: "/std/src/impl.ts" };
  assert.deepEqual(index.lib.get("Number"), { ...impl, member: "Number" });
  assert.deepEqual(index.lib.get("Number call"), { ...impl, member: "Number", role: "call" });
  assert.deepEqual(index.lib.get("Intl.NumberFormat"), { ...impl, member: "NumberFormat", holder: "Intl" });
  assert.deepEqual(index.lib.get("Array.prototype.map"), { ...impl, owner: "Array", member: "map" });
  assert.deepEqual(index.lib.get("Array.prototype.@@iterator"), { ...impl, owner: "Array", member: "@@iterator", symbol: true });
  // only a global that can be called without `new` is a constructor in the member table
  assert.deepEqual([...index.members].map(([owner, members]) => [owner, [...members.keys()].sort()]).sort(),
    [["Array", ["@@iterator", "map"]], ["Number", ["constructor"]]]);
  const owner = "Array.prototype.";
  assert.equal(index.lib.get(owner + libMemberName("@\x01iterator"))?.def, "std:src/impl.ts#convert");
  assert.equal(libMemberName("@@iterator"), undefined);
  assert.deepEqual(index.errors, []);
});

test("an enum's values are its members' numbers / strings, owned by Number / String (libOwnersOfType)", () => {
  const tt = new TypeTable();
  const owners = (ty) => { const out = new Set(); libOwnersOfType(tt, ty, new Set(["std:lib/lib.es5.d.ts"]), out); return [...out].sort(); };
  const num = { name: "A", kind: LIT_NUMBER, numValue: 1 }, num2 = { name: "B", kind: LIT_NUMBER, numValue: 2 };
  const str = { name: "S", kind: LIT_STRING, strValue: "s" };
  const def = makeDefKey("app:main.ts", "E");
  assert.deepEqual(owners(tt.internEnum(def, [num, num2])), ["Number"]);
  assert.deepEqual(owners(tt.internEnum(makeDefKey("app:main.ts", "S"), [str])), ["String"]);
  // a mixed enum has both owners; its member type E.A only the member's own
  assert.deepEqual(owners(tt.internEnum(makeDefKey("app:main.ts", "M"), [num, str])), ["Number", "String"]);
  assert.deepEqual(owners(tt.internEnum(makeDefKey("app:main.ts", "M"), [num, str], "S")), ["String"]);
  assert.deepEqual(owners(tt.internUnion([tt.internEnum(def, [num, num2]), tt.internString()])), ["Number", "String"]);
});
