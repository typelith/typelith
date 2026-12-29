// Run-time operations implemented only by std (spread, slices of rest destructuring, dictionaries…): the frontend calls std's language items directly (t5-lang.ts),
// the backend has no "primitive back to language item" relay; without std in the program the frontend reports that std's language item is needed and does not fall back to a local implementation. Without the checker the suite is "NOT RUN".

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";

const SRC = "const xs: number[] = [1, 2, 3];\nconst ys = [...xs];\nexport const n = ys.length;\n";

describe("run-time operations call std language items directly from the frontend", () => {
  it(`without std in the program: expansion reports "needs the std language item" and does not fall back to a local implementation`, async () => {
    await assert.rejects(compileSource(SRC), /needs std's @lang arraySlice/);
  });

  it("with std (stdClosure): expansion calls std's @lang arraySlice directly, no primitives in MIR", async () => {
    const out = await compileSource(SRC, ({ stdClosure: true }));
    const lang = out.std?.index.lang.get("arraySlice")?.def;
    assert.ok(lang?.startsWith("std:src/collections/array.ts#"), `arraySlice → ${lang}`);
    assert.ok(out.hirModules.has("std:src/collections/array.ts"));
    const view = programViewOf(out.program, out.std.index.lang);
    assert.equal(view.langItem("arraySlice"), view.canonical(lang));
    const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), view);
    const text = printFunc(mod, instantiateModuleDev(view, mod).find((i) => i.defKey.endsWith("#<init>")).func);
    assert.doesNotMatch(text, /intrinsic/);
    assert.ok(text.includes(`call @"${view.canonical(lang)}"`), text);
  });
});
