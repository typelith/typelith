// std has exactly two binding namespaces, split by "emitted or called":
//   lith:internal:core = everything the compiler emits inline from the registry (scalar LLVM operations and managed object primitives);
//   lith:internal:runtime   = calls to lithrt_* entries, one to one with crates/lith-abi.
// This test mechanically guards the two ownership rules: a declaration on the wrong side fails here.
import { checkoutAbi } from "./support/rt-table.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "../../../tools/lib/typescript.mjs";

import { INTRINSICS } from "../src/hir/intrinsics/registry-defs.ts";
import { registryEmitterNames } from "../src/emit/ir/m5-registry.ts";
import { OP_ARR_GET, OP_ARR_LEN, OP_ARR_SET, opInfo } from "../src/mir/ir/ops.ts";
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";
import { runtimeBindingFiles } from "../../../tools/codegen/gen-rt-bindings.ts";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CORE_DTS = join(LITH, "packages/std/primitives.d.ts");
const RT_DTS = join(LITH, "packages/std/internal-runtime.d.ts");

/** Exported names of a `declare module`: functions by name, `export const ns: { … }` expanded to `ns.member`. */
function exportedNames(path, moduleName) {
  const file = ts.parse(path, readFileSync(path, "utf8"));
  const mod = file.statements.find((s) => ts.isModuleDeclaration(s) && s.name.text === moduleName);
  assert.ok(mod, `${path} declares ${moduleName}`);
  const names = [];
  const members = (prefix, node) => {
    for (const m of node.members) {
      const name = prefix + "." + m.name.text;
      if (ts.isPropertySignatureDeclaration(m) && ts.isTypeLiteralNode(m.type)) members(name, m.type);
      else names.push(name);
    }
  };
  for (const s of mod.body.statements) {
    // A class decorator is a mark for the front end, not an operation.
    if (ts.isFunctionDeclaration(s) && s.parameters.at(-1)?.type?.getText(file) === "ClassDecoratorContext") continue;
    if (ts.isFunctionDeclaration(s)) names.push(s.name.text);
    else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) members(d.name.text, d.type);
  }
  return names;
}

describe("std binding namespaces: lith:internal:core is emitted, lith:internal:runtime is called", () => {
  const core = exportedNames(CORE_DTS, "lith:internal:core");
  const rt = exportedNames(RT_DTS, "lith:internal:runtime");
  const table = loadAbiManifest(checkoutAbi);

  it("every lith:internal:core entry has a registry row and an inline emitter, and none names a lithrt symbol", () => {
    // arr.get / arr.len / arr.set are lowered to MIR ops (m1-lower-hir, N12) and emitted as ordinary MIR instructions.
    const emitters = new Set([...registryEmitterNames(), ...[OP_ARR_GET, OP_ARR_LEN, OP_ARR_SET].map((op) => opInfo(op).name)]);
    const rows = new Map(INTRINSICS.map((d) => [d.name, d]));
    assert.ok(core.length > 100);
    for (const name of core) {
      const row = rows.get(name);
      assert.ok(row, `${name} is declared in lith:internal:core but has no registry row`);
      assert.ok(row.op >= 0 || emitters.has(name), `${name} has neither a machine op nor a registry emitter`);
      assert.doesNotMatch(name, /lithrt/i, name);
      assert.ok(!table.byManaged.has(name), `${name} is a lithrt_* binding (belongs in lith:internal:runtime)`);
    }
    assert.deepEqual([...core].sort(), [...rows.keys()].sort(), "core declarations = registry rows");
  });

  it("every lith:internal:runtime entry is a lithrt_* entry of lith-abi with the generated parameter list and result", () => {
    assert.ok(rt.length > 100);
    const rows = new Set(INTRINSICS.map((d) => d.name));
    const regenerated = runtimeBindingFiles(checkoutAbi).get("packages/std/internal-runtime.d.ts");
    assert.equal(readFileSync(RT_DTS, "utf8"), regenerated, "internal-runtime.d.ts is generated 1:1 from AbiManifestV1 (run tools/gen.mjs rt)");
    for (const name of rt) {
      assert.ok(table.byManaged.has(name), `${name} has no lithrt_* entry in lith-abi`);
      assert.ok(!rows.has(name), `${name} is also a registry row (belongs in lith:internal:core)`);
    }
  });
});
