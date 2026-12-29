// t4-loops: TK_FOR_IN desugars through a std language item (`@lang forInKeys`) into an index loop over the key array;
// the program closure pulls in the std module of these language items by the real SEC_IMPORTS.
import { tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { makeModuleKey } from "../src/hir/ids.ts";
import {
  BOP_EQ,
  HK_CALL_DIRECT,
  HK_LOOP,
  TK_FOR_IN,
  TK_FOR_OF,
  VAR_CONST,
  VAR_LET,
} from "../src/hir/schema.ts";
import { BIND_LET, IMP_FUNC } from "../src/hir/tree/segment.ts";
import { dumpTreeSeg } from "../src/hir/tree/dump.ts";
import { runT4Desugar } from "../src/fe/passes/t4/t4-loops.ts";
import { FOR_IN_HAS_LANG, FOR_IN_KEYS_LANG } from "../src/fe/assemble/stdlib.ts";

function countKind(seg, kind) {
  let n = 0;
  for (let i = 1; i < seg.nodeCount; i++) if (seg.kindOf(i) === kind) n++;
  return n;
}

/** `for (const k in o)`, `for (const k in d)` (dictionary) and `outer: for (last in d)` (existing binding, dictionary, labeled) */
function buildSegment() {
  const { work, tt, tb, str: strTy, num: numTy } = tirFixture(makeModuleKey("app", "src/for-in.ts"));
  const objTy = tt.internObject({ members: [{ name: "a", type: numTy, flags: 0 }] });
  const dictTy = tt.internObject({ members: [], stringIndex: numTy });
  const oBind = work.addBind("o", objTy, BIND_LET);
  const dBind = work.addBind("d", dictTy, BIND_LET);
  const kBind = work.addBind("k", strTy, BIND_LET);
  const k2Bind = work.addBind("k2", strTy, BIND_LET);
  const lastBind = work.addBind("last", strTy, BIND_LET);
  const outer = work.internStr("outer");

  work.addRoot(tb.forInStmt(tb.varStmt(VAR_CONST, tb.ident(strTy, kBind)), tb.ident(objTy, oBind), tb.block([])));
  work.addRoot(tb.forInStmt(tb.varStmt(VAR_CONST, tb.ident(strTy, k2Bind)), tb.ident(dictTy, dBind), tb.block([])));
  work.addRoot(tb.varStmt(VAR_LET, tb.ident(strTy, lastBind), tb.litStr(strTy, "")));
  work.addRoot(
    tb.forInStmt(
      tb.ident(strTy, lastBind),
      tb.ident(dictTy, dBind),
      tb.block([tb.ifStmt(tb.binary(tt.internBoolean(), BOP_EQ, tb.ident(strTy, lastBind), tb.litStr(strTy, "a")), tb.continueStmt(outer))]),
      outer,
    ),
  );
  return { work, tt, strTy };
}

describe("t4-loops: for..in over std's key-array language items", () => {
  it("lowering records its actual std dependency", () => {
    const { work, tt } = buildSegment();
    runT4Desugar(work, tt, { langItem(seg, types, name) {
      const type = types.internUnknown();
      return { ref: seg.addImport(makeModuleKey("std", "src/values/object.ts"), name, IMP_FUNC, type), type };
    } });
    assert.ok(Array.from({ length: work.importCount }, (_, i) => work.getImport(i).declPath).includes(FOR_IN_KEYS_LANG));
  });

  it("desugars to indexed loops over forInKeys(o), and asks before each round whether an object still has the key", () => {
    const { work, tt, strTy } = buildSegment();
    const asked = [];
    const refs = new Map();
    const langItem = (seg, types, name) => {
      asked.push(name);
      if (!refs.has(name)) {
        const type = types.internFunc([{ params: [{ name: "o", type: types.internUnknown() }], returnType: types.internArray(strTy, false) }]);
        refs.set(name, { ref: seg.addImport(makeModuleKey("std", "src/values/object.ts"), `__rt_${name}`, IMP_FUNC, type), type });
      }
      return refs.get(name);
    };
    runT4Desugar(work, tt, { langItem });

    assert.equal(countKind(work, TK_FOR_IN), 0);
    assert.equal(countKind(work, TK_FOR_OF), 0);
    assert.equal(countKind(work, HK_LOOP), 3, "every for..in is an indexed loop over a fresh key array");
    assert.equal(countKind(work, HK_CALL_DIRECT), 6);
    assert.deepEqual([...new Set(asked)], [FOR_IN_KEYS_LANG, FOR_IN_HAS_LANG]);
    const dump = dumpTreeSeg(work);
    const targets = [];
    for (let i = 1; i < work.nodeCount; i++) if (work.kindOf(i) === HK_CALL_DIRECT) targets.push(work.slotA(i));
    const forInKeys = refs.get(FOR_IN_KEYS_LANG).ref;
    assert.deepEqual(targets.filter((t) => t === forInKeys).length, 3, dump);
    assert.equal((dump.match(/HK_IF \(HK_CALL_DIRECT /g) ?? []).length, 3, dump);
    // the label stays on the loop that `continue outer` targets
    const outer = work.internStr("outer");
    let labeled = 0;
    for (let i = 1; i < work.nodeCount; i++) if (work.kindOf(i) === HK_LOOP && work.slotA(i) === outer) labeled++;
    assert.equal(labeled, 1, dump);
  });

  it("is an internal error without std's language items (std always comes with dev programs)", () => {
    const { work, tt } = buildSegment();
    assert.throws(() => runT4Desugar(work, tt, {}), /for\.\.in` needs std's @lang forInKeys/);
  });
});
