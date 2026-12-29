// Cross-check the proved rows against the checked-in Rust producer output
// and the actual compiler loaders, including optional tag padding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ABI_BOUNDARY_V1 } from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";
import { loadAbiManifest } from "../../packages/compiler/src/emit/runtime/rt-signature.ts";
import { appModulesOf } from "../../packages/compiler/src/driver/project/app-modules.ts";

const manifest = JSON.parse(readFileSync(new URL("../../crates/lith-abi/abi.gen.json", import.meta.url)));
const { bySymbol } = loadAbiManifest(manifest);
const rows = key => ABI_BOUNDARY_V1.filter(([k]) => k === key).map(([, ...fields]) => fields);
const values = key => {
  const matches = rows(key);
  assert.equal(matches.length, 1, key);
  return matches[0];
};
assert.deepEqual(values("AbiManifestV1"), [String(manifest.schemaVersion)]);
for (const e of bySymbol.values()) {
  for (const p of e.params) {
    assert.ok(values("ParamRole").includes(p.role), e.symbol);
    assert.ok(values("EscapeMode").includes(p.escape), e.symbol);
    assert.ok(values("OwnershipMode").includes(p.ownership), e.symbol);
  }
  assert.ok(values("AbiReturn.convention").includes(e.ret.convention), e.symbol);
}
const shared = [...bySymbol.values()].filter(e =>
  [e.ret, ...e.params].some(p => p.kind === "SharedBlockHandle"));
assert.deepEqual(rows("entry"), shared.map(({ symbol, ret }) =>
  [symbol, ret.kind, ret.pointee ?? "", ret.convention]));
assert.deepEqual(rows("param"), shared.flatMap(e => e.params.map(p =>
  [e.symbol, p.name, p.kind, p.role, p.escape, p.ownership])));

for (const projection of values("records.projection")) {
  for (const [kind, width, ownership] of rows("RecordOut")) {
    const size = Number(width);
    const field = { name: "data", kind, size, align: size, optional: true, offset: size, ownership };
    const record = { k: "record", rt: 1, m: "lith:native:demo", name: "Data", projection,
      size: size * 2, align: size, fields: [field] };
    assert.deepEqual(appModulesOf([record])[0].records[0].fields, [field]);
    assert.throws(() => appModulesOf([{ ...record, fields: [{ ...field, offset: 0 }] }]), /alignment or offset/);
  }
}
console.log("AbiManifestV1:", bySymbol.size, "entries,", shared.length, "shared,",
  rows("RecordOut").length, "carriers");
