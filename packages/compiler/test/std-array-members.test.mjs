// `key in array` with a computed key asks a list of names in std (isArrayMethod). The compiler answers a literal key from the bindings
// `__lib_Array$prototype$*`. Both have to give the same answer, so a method that gets a binding needs its name in the list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import * as ts from "../../../tools/lib/typescript.mjs";
import { stdBindingName } from "../src/fe/assemble/stdlib.ts";
import { stdMembersOf } from "../src/hir/shared/method-owners.ts";

const STD = fileURLToPath(new URL("../../std/src", import.meta.url));

function boundArrayMembers() {
  const lib = new Map();
  for (const file of globSync("**/*.ts", { cwd: STD })) {
    for (const s of ts.parse(file, readFileSync(join(STD, file), "utf8")).statements) {
      if (!ts.isExportDeclaration(s) || !s.exportClause || !ts.isNamedExports(s.exportClause)) continue;
      for (const e of s.exportClause.elements) {
        const binding = stdBindingName(e.name.text);
        if (binding?.tag === "lib") lib.set(binding.role === undefined ? binding.value : `${binding.value} ${binding.role}`, binding);
      }
    }
  }
  return [...stdMembersOf(lib).get("Array")].filter(([, binding]) => binding.symbol !== true).map(([name]) => name).sort();
}

function listedNames() {
  const names = [];
  const file = ts.parse("object.ts", readFileSync(join(STD, "values/object.ts"), "utf8"));
  const list = file.statements.find((s) => ts.isFunctionDeclaration(s) && s.name.text === "isArrayMethod");
  const visit = (node) => {
    if (ts.isCaseClause(node)) names.push(node.expression.text);
    node.forEachChild(visit);
  };
  visit(list);
  return names.sort();
}

test("`in` on an array knows exactly the array methods that the compiler binds", () => {
  const bound = boundArrayMembers();
  assert.ok(bound.includes("push") && bound.includes("constructor"), bound.join());
  assert.deepEqual(listedNames(), bound);
});
