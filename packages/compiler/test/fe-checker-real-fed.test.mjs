// End to end against the real checker: pure string dictionaries, `delete`,
// numeric / constant computed keys, concrete mapped types, object spread, regular expression and bigint literals,
// self-referencing named function expressions, `using` / `await using` and `for-of` over existing bindings. Each sample is compiled twice in two fresh the checker processes; TIR must pass verifyTirSeg, HIR verifyHirSeg,
// and both HIR dumps must be identical. Without the binary the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileDiags, compileVerified, deterministicSamples, formatDiags } from "./support/verified.mjs";

const compileOk = (files) => compileVerified(files, mod => !mod.startsWith("std:"));
const SAMPLES = ["dictionaries", "obj-spread", "literals", "using"];

describe("real checker lithEmitTir: dictionaries, object spread, regex / bigint literals, using, for-of targets", () => {
  const compiled = deterministicSamples(SAMPLES, compileOk);

  it("writes dictionaries as string-index objects, delete as TK_DELETE, numeric / constant keys by property name", async () => {
    const { tir, hir } = await compiled("dictionaries");
    // `o["a"]` is `o.a` (a string literal element key is written as HK_PROP)
    assert.match(tir, /TK_DELETE :t\d+ \(HK_PROP :t\d+ "a"/);
    assert.match(tir, /TK_DELETE :t\d+ \(HK_PROP :t\d+ "e"/);
    // a dictionary read by a constant name is an ordinary property read (the key is in the object's ext table)
    assert.match(hir, /HK_PROP_SET :t\d+ prop="d" \(HK_LOCAL_GET :t\d+ b\d+\("counts"\)\)/);
    assert.match(hir, /HK_PROP_SET :t\d+ prop="e" \(HK_LOCAL_GET :t\d+ b\d+\("counts"\)\)/);
    assert.doesNotMatch(hir, /__rt_(jsonGet|dictSet|dictNew)/);
    assert.doesNotMatch(tir, /\(TK_VAR_STMT var=const \(TK_IDENT :t(\d+) b\d+\("bag"\)\) \(HK_OBJECT_LIT :t\1\)/); // a literal keeps its own type
    for (const key of ["3", "computed", "7", "1.5"]) assert.match(tir, new RegExp(`HK_OBJ_PROP :t\\d+ "${key.replace(".", "\\.")}"`), key);
  });

  it("writes object spread entries as TK_OBJ_SPREAD in source order", async () => {
    const { tir } = await compiled("obj-spread");
    for (const src of ["base", "maybe", "dict"]) assert.match(tir, new RegExp(`TK_OBJ_SPREAD :t\\d+ \\(TK_IDENT :t\\d+ b\\d+\\("${src}"\\)\\)`), src);
  });

  it("writes regex literals, bigint literals (i64 and wide) and self-named function expressions", async () => {
    // The dependency lith:fs (Stats) contains arrows. Check the function syntax in the fixture itself.
    const { mainTir: tir } = await compiled("literals");
    assert.match(tir, /TK_REGEX :t\d+ pattern="a\(b\+\)c" reFlags="gi"/);
    assert.match(tir, /HK_LIT_BIGINT :t\d+ /);
    assert.match(tir, /HK_LIT_BIGINT :t\d+ flags=1 12345678901234567890123n/);
    assert.match(tir, /HK_LIT_BIGINT :t\d+ 42n/);
    assert.match(tir, /TK_VAR_STMT var=const \(TK_IDENT :t\d+ b\d+\("fact"\)\) \(TK_FN_EXPR/);
    assert.match(tir, /TK_CALL :t\d+ \(TK_IDENT :t\d+ b\d+\("f"\)\)/);
    assert.doesNotMatch(tir, /TK_ARROW_FN/);
  });

  it("writes using / await using as TK_VAR_STMT kinds 3 / 4 and for-of targets as lvalues / patterns", async () => {
    const { tir } = await compiled("using");
    assert.match(tir, /TK_VAR_STMT var=using \(TK_IDENT :t\d+ b\d+\("a"\)\)/);
    assert.match(tir, /TK_VAR_STMT var=await_using \(TK_IDENT :t\d+ b\d+\("r"\)\)/);
    assert.match(tir, /\(TK_FOR_OF \(TK_IDENT :t\d+ b\d+\("last"\)\)/);
    assert.match(tir, /\(TK_FOR_OF \(TK_PAT_ARRAY/);
    assert.match(tir, /\(TK_FOR_OF \(HK_PROP :t\d+ "v"/);
  });

  it("rejects delete on arrays (TSS1005; objects are fine) and dictionaries outside the model (TSS8001 / TSS1041)", async () => {
    const del = await compileDiags({
      "main.ts": "const o: { a?: number } = { a: 1 };\nconst xs = [1, 2];\ndelete o.a;\ndelete xs[0];\nconsole.log(o, xs);\n",
    });
    assert.deepEqual(del.filter((d) => d.code === "TSS1005").map((d) => d.line), [4], formatDiags(del));
    const num = await compileDiags({ "main.ts": "const r: Record<number, string> = {};\nconsole.log(r[1]);\n" });
    assert.ok(num.some((d) => d.code === "TSS8001" && /`number` keys/.test(d.message)), formatDiags(num));
    // named members next to an index signature are fine (TSS1009 lifted); the subset pass reports TSS1041 type-parameter keys first
    const generic = await compileDiags({
      "main.ts": "function f<K extends string>(k: K): Record<K, number> { const r = {} as Record<K, number>; r[k] = 1; return r; }\nconsole.log(f(\"a\").a);\n",
    });
    assert.ok(generic.some((d) => d.code === "TSS1041"), formatDiags(generic));
  });
});
