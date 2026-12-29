// Development helper (not a test): counts the HK_INTRINSIC numbers and names a program (with std) uses.
// node --import ../../host-node/src/ts-loader.mjs test/support/intr-census.mjs <file.ts>
import { readFileSync } from "node:fs";
import { compileSource } from "./front-end.mjs";
import { HK_INTRINSIC } from "../../src/hir/schema.ts";
import { registryIntrinsicDef } from "./registry-intrinsic.mjs";
import { intrinsicInfo } from "../../src/mir/lowering/intrinsics.ts";
import { sigText } from "../../src/hir/intrinsics/registry-defs.ts";
const out = await compileSource(readFileSync(process.argv[2], "utf8"), ({ stdClosure: true }));
const count = new Map();
const mods = new Map();
for (const [k, seg] of out.hirModules) {
  for (let n = 1; n < seg.nodeCount; n++) {
    if (seg.kindOf(n) !== HK_INTRINSIC) continue;
    const id = seg.slotA(n);
    count.set(id, (count.get(id) ?? 0) + 1);
    if (!mods.has(id)) mods.set(id, new Set());
    mods.get(id).add(k);
  }
}
const kind = d => d.op >= 0 ? "MACHINE" : "PRIM";
const rows = [...count].sort((a, b) => b[1] - a[1]);
const missing = { PRIM: 0, MACHINE: 0, other: 0 };
for (const [id, c] of rows) {
  const d = registryIntrinsicDef(id);
  const have = intrinsicInfo(id) !== undefined;
  if (!have) missing[d ? kind(d) : "other"]++;
  console.log(`${have ? "ok " : "-- "} ${id} ${d ? kind(d) + " " + d.name + sigText(d.sig) : ""} x${c} [${[...mods.get(id)].length} mods]`);
}
console.log("modules", out.hirModules.size, "missing", JSON.stringify(missing));
