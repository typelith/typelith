import { releaseLowering } from "../../packages/compiler/src/mir/pipeline/release-pipeline.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { compileSource } from "../../packages/compiler/test/support/front-end.mjs";
import { makeDefKey, makeModuleKey } from "../../packages/compiler/src/hir/ids.ts";
import { programViewOf } from "../../packages/compiler/src/mir/ir/program-view.ts";
import { lowerProgramDev } from "../../packages/compiler/src/mir/pipeline/dev-pipeline.ts";
import { calleeSig } from "../../packages/compiler/src/mir/legalization/m4-legalize-rep.ts";
import { emitModuleUnit } from "../../packages/compiler/src/emit/runtime/m5-program-units.ts";
import { sym } from "../../packages/compiler/src/emit/ir/m5-mangle.ts";
import { valueCodec } from "../../packages/compiler/src/emit/ir/m5-value-codec.ts";
import { loadAbiManifest } from "../../packages/compiler/src/emit/runtime/rt-signature.ts";
import { targetFacts } from "../../packages/compiler/src/util/target.ts";

const rt = loadAbiManifest(JSON.parse(readFileSync(process.argv[2], "utf8")), 32);
const fe = await compileSource(readFileSync(new URL("firmware.ts", import.meta.url), "utf8"));
// The target goes in as the driver passes it (devEmitContext): a field set afterwards goes stale silently when it is renamed.
const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules, undefined, undefined, false, false, true, targetFacts(32));
const lower = process.argv[3] === "--release" ? releaseLowering() : lowerProgramDev;
const key = makeModuleKey("demo", "main.ts");
const entry = makeDefKey(key, "firmware");
const { mir1, instances } = lower(view, fe.hirModules).find(m => m.mir1.moduleKey === key);
const main = instances.find(i => i.defKey === entry);
assert.ok(main && main.func.env < 0);
assert.deepEqual(valueCodec(32).directDecl(calleeSig(view, entry, main.func)),
  { ret: "ptr", params: ["ptr", "float"] });
const unit = emitModuleUnit(view, mir1, instances, rt, undefined, { demand: new Set() });
assert.match(unit.llText, /fadd float/);
assert.match(unit.llText, /fmul float/);
assert.doesNotMatch(unit.llText, /\bdouble\b/);
writeFileSync("out/embedded32/firmware.ll", unit.llText);
writeFileSync("out/embedded32/entry", sym.fn(entry));
