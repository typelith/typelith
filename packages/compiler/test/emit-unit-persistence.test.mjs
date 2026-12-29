// Both modes are cached by emitted content. Numbering changes must move the key.
import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSource } from "./support/front-end.mjs";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { PROG_ROOT_UNITS } from "../src/emit/runtime/m5-program-units.ts";

const manifest = {
  layoutHash: 1n, layoutSymbol: "lith_layout_v1",
  abi: checkoutAbi,
};

test("the parts of the program root are marked, module units are not", async () => {
  const fe = await compileSource("class P { constructor(public x: number) {} } export const s = [new P(1), new P(2)].map((p) => p.x).join(',');", { stdClosure: true });
  const isRoot = (u) => PROG_ROOT_UNITS.includes(u.name);
  const dev = emitDevUnits(fe, manifest);
  const devModules = dev.filter((u) => !isRoot(u) && u.name !== "lith_support" && u.name !== "thunks");
  assert.ok(devModules.length > 1);
  for (const u of devModules) assert.equal(!u.root, true, u.name);
  const release = emitDevUnits(fe, manifest, releaseLowering());
  const numbered = release.filter((u) => !isRoot(u) && u.name !== "lith_support");
  assert.ok(numbered.length > 1);
  for (const u of numbered) assert.equal(!u.root, true, u.name);
  for (const u of dev.filter(isRoot)) assert.equal(!u.root, false, u.name);
  for (const u of release.filter(isRoot)) assert.equal(!u.root, false, u.name);
});
