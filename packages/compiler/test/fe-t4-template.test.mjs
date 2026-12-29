// t4-ops-chain: tagged templates (TK_TAGGED_TEMPLATE) desugar into ordinary TK_CALL (t4-template.ts): the template object is a module-level cache per call site
// `$tpl$N ?? ($tpl$N = templateObject(cooked, raw))`; t5 then no longer distinguishes tagged templates. The program closure pulls in the std module
// of `@lang templateObject` by the real SEC_IMPORTS.
import { tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { makeModuleKey } from "../src/hir/ids.ts";
import {
  HK_CALL_DIRECT, HK_GLOBAL_GET, HK_GLOBAL_SET, HK_LIT_NUM, HK_LOGICAL, LOP_NULLISH, TK_CALL, TK_TAGGED_TEMPLATE,
} from "../src/hir/schema.ts";
import { BIND_LET, IMP_FUNC } from "../src/hir/tree/segment.ts";
import {
  createHirEditor, readBinaryLeft, readBinaryRight, readCallArgAt, readCallArgCount, readGlobalSetValue,
  readLogicalOp,
} from "../src/hir/tree/ops.ts";
import { runT4Desugar } from "../src/fe/passes/t4/t4-loops.ts";
import { TEMPLATE_OBJECT_LANG } from "../src/fe/assemble/stdlib.ts";

function countKind(seg, kind) {
  let n = 0;
  for (let i = 1; i < seg.nodeCount; i++) if (seg.kindOf(i) === kind) n++;
  return n;
}

/** `tag`a${1}b`` and `tag`x`` (the shape of lithEmitTir: [cooked, raw, ...substitutions]) */
function buildSegment() {
  const { work, tt, tb } = tirFixture(makeModuleKey("app", "src/tpl.ts"));
  const ed = createHirEditor(work);
  const strTy = tt.internString();
  const numTy = tt.internNumber();
  const arrTy = tt.internArray(strTy, true);
  const tagTy = tt.internFunc([{ params: [{ name: "s", type: arrTy }, { name: "v", type: numTy }], returnType: strTy }]);
  const tagBind = work.addBind("tag", tagTy, BIND_LET);
  const lits = (xs) => ed.arrayLit(arrTy, xs.map((x) => ed.litStr(strTy, x)));
  work.addRoot(ed.exprStmt(tb.taggedTemplate(strTy, tb.ident(tagTy, tagBind), [lits(["a", "b"]), lits(["a", "b"]), ed.litNum(numTy, 1)])));
  work.addRoot(ed.exprStmt(tb.taggedTemplate(strTy, tb.ident(tagTy, tagBind), [lits(["x\n"]), lits(["x\\n"])])));
  return { work, tt, strTy, arrTy };
}

describe("t4: tagged templates become ordinary calls", () => {
  it("lowering records its actual std dependency", () => {
    const { work, tt } = buildSegment();
    runT4Desugar(work, tt, { langItem(seg, types, name) {
      const type = types.internUnknown();
      return { ref: seg.addImport(makeModuleKey("std", "src/text/string.ts"), name, IMP_FUNC, type), type };
    } });
    assert.ok(Array.from({ length: work.importCount }, (_, i) => work.getImport(i).declPath).includes(TEMPLATE_OBJECT_LANG));
  });

  it("rewrites each site to TK_CALL(tag, [$tpl$N ?? ($tpl$N = templateObject(cooked, raw)), ...substitutions])", () => {
    const { work, tt, arrTy } = buildSegment();
    let ref;
    const langItem = (seg, types, name) => {
      assert.equal(name, TEMPLATE_OBJECT_LANG);
      const type = types.internFunc([{ params: [{ name: "c", type: arrTy }, { name: "r", type: arrTy }], returnType: arrTy }]);
      ref ??= seg.addImport(makeModuleKey("std", "src/text/string.ts"), "__rt_templateObject", IMP_FUNC, type);
      return { ref, type };
    };
    runT4Desugar(work, tt, { langItem });
    assert.equal(countKind(work, TK_TAGGED_TEMPLATE), 0);
    const calls = [0, 1].map((i) => work.slotA(work.rootAt(i)));
    const caches = new Set();
    for (const [i, call] of calls.entries()) {
      assert.equal(work.kindOf(call), TK_CALL);
      assert.equal(readCallArgCount(work, call), i === 0 ? 2 : 1);
      const obj = readCallArgAt(work, call, 0);
      assert.equal(work.kindOf(obj), HK_LOGICAL);
      assert.equal(readLogicalOp(work, work.at(obj, HK_LOGICAL)), LOP_NULLISH);
      const get = readBinaryLeft(work, obj);
      const set = readBinaryRight(work, obj);
      assert.equal(work.kindOf(get), HK_GLOBAL_GET);
      assert.equal(work.kindOf(set), HK_GLOBAL_SET);
      assert.equal(work.slotA(get), work.slotB(set), "the site reads and fills the same cache");
      caches.add(work.slotA(get));
      const make = readGlobalSetValue(work, work.at(set, HK_GLOBAL_SET));
      assert.equal(work.kindOf(make), HK_CALL_DIRECT);
      assert.equal(work.slotA(make), ref);
    }
    assert.equal(caches.size, 2, "one cache per call site");
    assert.equal(work.kindOf(readCallArgAt(work, calls[0], 1)), HK_LIT_NUM);
  });

  it("is an internal error without std's templateObject", () => {
    const { work, tt } = buildSegment();
    assert.throws(() => runT4Desugar(work, tt, {}), /tagged template needs std's @lang templateObject/);
  });
});
