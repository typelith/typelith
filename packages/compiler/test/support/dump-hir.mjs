// Development helper (not a test): node --import ../../host-node/src/ts-loader.mjs test/support/dump-hir.mjs <file.ts> [--mir]
import { readFileSync } from "node:fs";
import { compileSource } from "./front-end.mjs";
import { dumpTreeSeg } from "../../src/hir/tree/dump.ts";
const file = process.argv[2];
const out = await compileSource(readFileSync(file, "utf8"), process.argv.includes("--std") ? { stdClosure: true } : {});
for (const [k, seg] of out.hirModules) {
  console.log(`=== ${k}`);
  console.log(dumpTreeSeg(seg, {}));
  for (let i = 0; i < seg.declCount; i++) console.log("decl", i, JSON.stringify(seg.getDecl(i)));
  for (let id = 1; id <= seg.bindCount; id++) console.log("bind", id, JSON.stringify(seg.getBind(id)));
}
