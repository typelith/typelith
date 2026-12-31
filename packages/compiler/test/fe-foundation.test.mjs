import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  allocAligned8,
  asSha256Hex,
  makeModuleKey,
} from "../src/hir/ids.ts";
import { sha256Utf8 } from "../src/hir/shared/hash.ts";
import { COMPILER_HIR_VERSION } from "../src/fe/base.ts";
import * as diag from "../src/fe/diag.ts";
import {
  computeLineStartsUtf8,
  resolveRawDiag,
  sortDiagnostics,
  TSS0005,
  TSS0011,
  TSS0018,
  TSS0019,
  TSS0020,
  TSS0013,
  TSS0014,
  TSS0015,
  TSS0016,
  TSS0017,
  TSS1037,
  TSS1038,
  TSS1085,
  TSS1088,
  TSS1089,
  utf8OffsetToLineCol,
} from "../src/fe/diag.ts";
import {
  InlineSerialWorkerPool,
  InMemoryFrontendCacheStore,
  NoopMacroRunner,
} from "../src/fe/host.ts";
import { RULES } from "../src/fe/checker/subset/rules.ts";
import {
  computeHirCacheKey,
  computeTirValidityKey,
  IncrementalPlanState,
} from "../src/fe/plan.ts";

const FRONTEND_DIAG_CODES = Object.values(diag).filter((v) => typeof v === "string" && v.startsWith("TSS"));

describe("@typelith/compiler/fe diag", () => {
  it("exports all required frontend and macro diagnostic codes", () => {
    assert.equal(TSS0005, "TSS0005");
    assert.equal(TSS1038, "TSS1038");
    assert.equal(TSS1037, "TSS1037");
    assert.equal(TSS0011, "TSS0011");
    assert.equal(TSS0013, "TSS0013");
    assert.equal(TSS0014, "TSS0014");
    assert.equal(TSS0015, "TSS0015");
    assert.equal(TSS0016, "TSS0016");
    assert.equal(TSS0017, "TSS0017");
    assert.equal(TSS0018, "TSS0018");
    assert.equal(TSS0019, "TSS0019");
    assert.equal(TSS0020, "TSS0020");
    assert.equal(TSS1085, "TSS1085");
    assert.equal(TSS1088, "TSS1088");
    assert.equal(TSS1089, "TSS1089");
    assert.equal(FRONTEND_DIAG_CODES.length, 15);
  });

  it("the rules of the subset give no code of the front end to another rule", () => {
    // A code that the other parts of the front end report too must be the same rule (TSS1037: the check of a constant regex runs in both).
    const rules = Object.entries(RULES), front = new Set(FRONTEND_DIAG_CODES);
    assert.ok(rules.length > 40, `${rules.length} rules`);
    assert.ok(front.has(TSS1038) && front.has(TSS1088));
    assert.deepEqual(rules.filter(([, rule]) => front.has(rule.code)).map(([name, rule]) => [name, rule.code]), [["regexSyntax", TSS1037]]);
    assert.deepEqual([RULES.workerURL.code, RULES.ffiAddonType.code], ["TSS1087", "LITH-FFI-002"]);
  });

  it("computes UTF-8 lineStarts and 1-based Unicode code point columns across Chinese, 4B Emoji, LF/CRLF/CR, and boundaries", () => {
    // Line 1: 'a'(1B @0), an ideograph (3B @1..3), an emoji (4B @4..7), 'b'(1B @8), '\n'(1B @9) => next line @10
    // Line 2: two ideographs (3B @10..12 and 3B @13..15), '\r\n'(2B @16..17) => next line @18
    // Line 3: "🚀x\ry"    -> '🚀'(4B @18..21), 'x'(1B @22), '\r'(1B @23) => Line 4: 'y'(1B @24)
    const src = "a中😀b\n你好\r\n🚀x\ry";
    const bytes = new TextEncoder().encode(src);
    const starts = computeLineStartsUtf8(bytes);

    assert.deepEqual(Array.from(starts), [0, 10, 18, 24]);

    // Line 1 columns
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 0), { line: 1, col: 1 }); // 'a'
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 1), { line: 1, col: 2 }); // the ideograph
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 2), { line: 1, col: 2 }); // in the middle of the ideograph it stays at col 2
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 4), { line: 1, col: 3 }); // '😀'
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 6), { line: 1, col: 3 }); // mid-byte inside 4B '😀' stays at col 3
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 8), { line: 1, col: 4 }); // 'b'

    // Line 2 columns (after LF)
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 10), { line: 2, col: 1 }); // the first ideograph
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 13), { line: 2, col: 2 }); // the second one

    // Line 3 & 4 columns (after CRLF and standalone CR)
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 18), { line: 3, col: 1 }); // '🚀'
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 22), { line: 3, col: 2 }); // 'x'
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 24), { line: 4, col: 1 }); // 'y'

    // Out-of-bounds clamping & byte-column fallback without utf8Bytes
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, -99), { line: 1, col: 1 });
    assert.deepEqual(utf8OffsetToLineCol(starts, bytes, 9999), { line: 4, col: 2 });
    assert.deepEqual(utf8OffsetToLineCol(starts, undefined, 8), { line: 1, col: 9 });
  });

  it("resolves raw diagnostics to Unicode line/col and sorts + deduplicates them", () => {
    const origText = "const 中文 = @badMacro(1);\nlet x = 2;\n";
    const origBytes = new TextEncoder().encode(origText);
    const origStarts = computeLineStartsUtf8(origBytes);
    const macroOrigStart = new TextEncoder().encode("const 中文 = ").byteLength; // 6 + 6 + 3 = 15
    const macroOrigEnd = macroOrigStart + "@badMacro(1)".length; // 27
    const line2Start = origBytes.indexOf(10) + 1;

    const dMacro1 = resolveRawDiag(
      { code: TSS0017, message: "macro subtype mismatch", file: "src/b.ts", utf8Pos: macroOrigStart, utf8End: macroOrigEnd },
      origStarts,
      origBytes,
    );
    const dMacroDup = resolveRawDiag(
      { code: TSS0017, message: "macro subtype mismatch", file: "src/b.ts", utf8Pos: macroOrigStart, utf8End: macroOrigEnd },
      origStarts,
      origBytes,
    );
    // "const " (6 cols) + two ideographs (2 cols) + " = " (3 cols) => macro '@' is at col 12!
    assert.equal(dMacro1.line, 1);
    assert.equal(dMacro1.col, 12);
    assert.equal(dMacro1.utf8Pos, macroOrigStart);
    assert.equal(dMacro1.utf8End, macroOrigEnd);

    const dLine2 = resolveRawDiag(
      { code: TSS0013, message: "invalid jump", file: "src/b.ts", utf8Pos: line2Start + 4, utf8End: line2Start + 5 },
      origStarts,
      origBytes,
    );
    assert.equal(dLine2.line, 2);
    assert.equal(dLine2.col, 5); // "let x" -> 'x' is col 5

    const dFileA = { code: TSS0005, message: "lib hidden", file: "src/a.ts", utf8Pos: 0, utf8End: 3, line: 1, col: 1 };
    const sorted = sortDiagnostics([dLine2, dMacro1, dFileA, dMacroDup]);
    assert.equal(sorted.length, 3);
    assert.deepEqual(
      sorted.map((d) => `${d.file}:${d.line}:${d.col}:${d.code}`),
      ["src/a.ts:1:1:TSS0005", "src/b.ts:1:12:TSS0017", "src/b.ts:2:5:TSS0013"],
    );
  });
});

describe("@typelith/compiler/fe host built-in implementations", () => {
  it("provides deterministic InlineSerialWorkerPool, InMemoryFrontendCacheStore, and NoopMacroRunner", async () => {
    const cache = new InMemoryFrontendCacheStore();
    const key = sha256Utf8("tir-k1");
    const deps = [makeModuleKey("std", "core.ts")];
    const ltre = allocAligned8(16);
    cache.putTir(key, { declHash: sha256Utf8("decl1"), externalDeps: deps, ltre });
    deps.push(makeModuleKey("std", "mutated.ts"));

    const hit = await cache.getTir(key);
    assert.ok(hit !== undefined);
    assert.equal(hit.externalDeps.length, 1); // isolated from external array mutation
    assert.equal(cache.tirSize, 1);

    const pool = new InlineSerialWorkerPool(async (n, idx) => {
      await Promise.resolve();
      return `${idx}:${n * 2}`;
    });
    const out = await pool.mapModules([10, 20, 30]);
    assert.deepEqual(out, ["0:20", "1:40", "2:60"]);

    let invoked = 0;
    new NoopMacroRunner().expandTypedMacros(makeModuleKey("app", "a.ts"), () => invoked++);
    assert.equal(invoked, 0);
  });
});

describe("@typelith/compiler/fe symmetric cache keys & IncrementalPlanState early cutoff", () => {
  const MOD_A = makeModuleKey("app", "a.ts");
  const MOD_B = makeModuleKey("app", "b.ts");
  const MOD_C = makeModuleKey("app", "c.ts");
  const MOD_D = makeModuleKey("app", "d.ts");

  it("computes order-independent canonical ValidityKey and HirCacheKey", () => {
    const hA = sha256Utf8("decl-a");
    const hB = sha256Utf8("decl-b");
    const srcHash = sha256Utf8("src-c");

    const vk1 = computeTirValidityKey({
      checkerVersion: "checker-v1",
      sourceHash: srcHash,
      moduleKey: MOD_C,
      role: "user",
      depDeclHashes: [
        [MOD_B, hB],
        [MOD_A, hA],
      ],
    });
    const vk2 = computeTirValidityKey({
      checkerVersion: "checker-v1",
      sourceHash: srcHash,
      moduleKey: MOD_C,
      role: "user",
      depDeclHashes: [
        [MOD_A, hA],
        [MOD_B, hB],
        [MOD_A, hA], // duplicate coalesced
      ],
    });
    assert.equal(vk1, vk2);

    const hkDefault = computeHirCacheKey({
      tirContentHash: sha256Utf8("tir-c"),
      depAndMacroDeclHashes: [
        [MOD_B, hB],
        [MOD_A, hA],
      ],
      macroImplHash: sha256Utf8("no-macros"),
    });
    const hkExplicit = computeHirCacheKey({
      compilerHirVersion: COMPILER_HIR_VERSION,
      tirContentHash: sha256Utf8("tir-c"),
      depAndMacroDeclHashes: [
        [MOD_A, hA],
        [MOD_B, hB],
      ],
      macroImplHash: sha256Utf8("no-macros"),
    });
    assert.equal(hkDefault, hkExplicit);

    const hkNewVer = computeHirCacheKey({
      compilerHirVersion: asSha256Hex("a-later-version"),
      tirContentHash: sha256Utf8("tir-c"),
      depAndMacroDeclHashes: [
        [MOD_A, hA],
        [MOD_B, hB],
      ],
      macroImplHash: sha256Utf8("no-macros"),
    });
    assert.notEqual(hkDefault, hkNewVer);
  });

  it("import cycle: SCC partners and the ValidityKey's partner-source term", () => {
    const state = new IncrementalPlanState();
    // a <-> b form a cycle; c imports a; d stands alone
    const r = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sha256Utf8("a"), staticDeps: [MOD_B] },
      { moduleKey: MOD_B, sourceHash: sha256Utf8("b"), staticDeps: [MOD_A, MOD_D] },
      { moduleKey: MOD_C, sourceHash: sha256Utf8("c"), staticDeps: [MOD_A] },
      { moduleKey: MOD_D, sourceHash: sha256Utf8("d"), staticDeps: [] },
    ]);
    assert.deepEqual(r.sccPartners(MOD_A), [MOD_B]);
    assert.deepEqual(r.sccPartners(MOD_B), [MOD_A]);
    assert.deepEqual(r.sccPartners(MOD_C), []);
    assert.deepEqual(r.sccPartners(MOD_D), []);

    const key = (partnerSrc) => computeTirValidityKey({
      checkerVersion: "checker-v1",
      sourceHash: sha256Utf8("a"),
      moduleKey: MOD_A,
      role: "user",
      depDeclHashes: [[MOD_D, sha256Utf8("decl-d")]],
      sccPartnerSources: [[MOD_B, partnerSrc]],
    });
    assert.equal(key(sha256Utf8("b")), key(sha256Utf8("b")));
    assert.notEqual(key(sha256Utf8("b")), key(sha256Utf8("b-edited")), "a partner's source edit changes the member's key");
  });

  it("C45: an SCC's effective hashes settle once every member is recorded, independent of the order", () => {
    const run = (order) => {
      const state = new IncrementalPlanState();
      const r = state.beginRound([
        { moduleKey: MOD_A, sourceHash: sha256Utf8("a"), staticDeps: [], reExportDeps: [MOD_B] },
        { moduleKey: MOD_B, sourceHash: sha256Utf8("b"), staticDeps: [MOD_A] },
        { moduleKey: MOD_C, sourceHash: sha256Utf8("c"), staticDeps: [MOD_A] },
      ]);
      assert.deepEqual(r.nextTirBatch(), [MOD_A, MOD_B]);
      const input = {
        [MOD_A]: { newDeclHash: sha256Utf8("decl-a"), externalDeps: [], reExportDeps: [MOD_B] },
        [MOD_B]: { newDeclHash: sha256Utf8("decl-b"), externalDeps: [MOD_A] },
      };
      assert.deepEqual(r.recordTirResult(order[0], input[order[0]]).settled, [], "the cycle is not complete yet");
      const out = r.recordTirResult(order[1], input[order[1]]).settled;
      assert.deepEqual(out.map((o) => o.moduleKey), [MOD_A, MOD_B]);
      return Object.fromEntries(out.map((o) => [o.moduleKey, o.effectiveDeclHash]));
    };
    const ab = run([MOD_A, MOD_B]);
    const ba = run([MOD_B, MOD_A]);
    assert.deepEqual(ab, ba);
    assert.notEqual(ab[MOD_A], sha256Utf8("decl-a"), "a's effective hash covers b's re-exported surface");
  });

  it("C45: a member of a cycle going dirty re-derives the whole cycle", () => {
    const state = new IncrementalPlanState();
    const specs = (sb) => [
      { moduleKey: MOD_A, sourceHash: sha256Utf8("a"), staticDeps: [], reExportDeps: [MOD_B] },
      { moduleKey: MOD_B, sourceHash: sb, staticDeps: [MOD_A] },
    ];
    const r1 = state.beginRound(specs(sha256Utf8("b1")));
    r1.recordTirResult(MOD_A, { newDeclHash: sha256Utf8("decl-a"), externalDeps: [], reExportDeps: [MOD_B] });
    r1.recordTirResult(MOD_B, { newDeclHash: sha256Utf8("decl-b1"), externalDeps: [MOD_A] });
    r1.commit();
    const r2 = state.beginRound(specs(sha256Utf8("b2")));
    assert.deepEqual(r2.initialTirDirty, [MOD_A, MOD_B]);
  });

  it("Scenario 1: internal function body change (newDeclHash === oldDeclHash) triggers Early Cutoff with 0 downstream the checker runs", () => {
    const state = new IncrementalPlanState();
    const sA1 = sha256Utf8("a:export function f(): number { return 1; }");
    const sB1 = sha256Utf8("b:import { f } from './a'; export const x = f();");
    const sC1 = sha256Utf8("c:import { x } from './b'; export const y = x + 1;");
    const declA1 = sha256Utf8("sig:f():number");
    const declB1 = sha256Utf8("sig:x:number");
    const declC1 = sha256Utf8("sig:y:number");

    // Cold Round 1: bottom-up a -> b -> c
    const r1 = state.beginRound([
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
      { moduleKey: MOD_A, sourceHash: sA1, staticDeps: [] },
      { moduleKey: MOD_B, sourceHash: sB1, staticDeps: [MOD_A] },
    ]);
    assert.deepEqual(r1.nextTirBatch(), [MOD_A]);
    r1.recordTirResult(MOD_A, { newDeclHash: declA1, externalDeps: [], tirSegRef: "tirA1" });
    assert.deepEqual(r1.nextTirBatch(), [MOD_B]);
    r1.recordTirResult(MOD_B, { newDeclHash: declB1, externalDeps: [MOD_A], tirSegRef: "tirB1" });
    assert.deepEqual(r1.nextTirBatch(), [MOD_C]);
    r1.recordTirResult(MOD_C, { newDeclHash: declC1, externalDeps: [MOD_B], tirSegRef: "tirC1" });
    assert.deepEqual(r1.nextTirBatch(), []);
    r1.recordHirResult(MOD_A, { hirSegRef: "hirA1", macroDeps: [] });
    r1.recordHirResult(MOD_B, { hirSegRef: "hirB1", macroDeps: [] });
    r1.recordHirResult(MOD_C, { hirSegRef: "hirC1", macroDeps: [] });
    r1.commit();

    // Hot Round 2: edit body of a.f() without changing exported signature
    const sA2 = sha256Utf8("a:export function f(): number { return 1 + 1; }");
    const r2 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA2, staticDeps: [] },
      { moduleKey: MOD_B, sourceHash: sB1, staticDeps: [MOD_A] },
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
    ]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_A]);
    const prop = r2.recordTirResult(MOD_A, { newDeclHash: declA1, externalDeps: [], tirSegRef: "tirA2" }).settled[0];
    assert.equal(prop.earlyCutoff, true);
    assert.deepEqual(prop.newlyTirDirty, []);

    // Downstream b and c have 0 the checker recomputations and enter reusedHirModules!
    assert.deepEqual(r2.nextTirBatch(), []);
    const sum2 = r2.commit();
    assert.deepEqual(sum2.evaluatedTirModules, [MOD_A]);
    assert.deepEqual(sum2.hirDirtyModules, [MOD_A]);
    assert.deepEqual(Array.from(sum2.reusedTirModules), [MOD_B, MOD_C]);
    assert.deepEqual(Array.from(sum2.reusedHirModules), [MOD_B, MOD_C]);
    assert.equal(state.getEntry(MOD_B)?.hirSegRef, "hirB1");
    assert.equal(state.getEntry(MOD_C)?.hirSegRef, "hirC1");
  });

  it("Scenario 2: unannotated inferred return type change propagates to direct dependent and hits secondary Early Cutoff", () => {
    const state = new IncrementalPlanState();
    const sA1 = sha256Utf8("a-v1");
    const sB1 = sha256Utf8("b-v1");
    const sC1 = sha256Utf8("c-v1");
    const declA1 = sha256Utf8("a:returns-number");
    const declB1 = sha256Utf8("b:returns-boolean"); // b explicitly returns boolean `a() !== undefined`
    const declC1 = sha256Utf8("c:returns-void");

    // Seed Round 1: c -> b -> a
    const r1 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA1, staticDeps: [] },
      { moduleKey: MOD_B, sourceHash: sB1, staticDeps: [MOD_A] },
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
    ]);
    for (const [m, h, deps] of [
      [MOD_A, declA1, []],
      [MOD_B, declB1, [MOD_A]],
      [MOD_C, declC1, [MOD_B]],
    ]) {
      assert.deepEqual(r1.nextTirBatch(), [m]);
      r1.recordTirResult(m, { newDeclHash: h, externalDeps: deps });
    }
    r1.commit();

    // Round 2: unannotated `export function a()` changes inferred return type from number to string
    const sA2 = sha256Utf8("a-v2-returns-string");
    const declA2 = sha256Utf8("a:returns-string");
    const r2 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA2, staticDeps: [] },
      { moduleKey: MOD_B, sourceHash: sB1, staticDeps: [MOD_A] },
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
    ]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_A]);
    const propA = r2.recordTirResult(MOD_A, { newDeclHash: declA2, externalDeps: [] }).settled[0];
    assert.equal(propA.earlyCutoff, false);
    assert.deepEqual(propA.newlyTirDirty, [MOD_B]);

    // b is now triggered; b's own exported signature remains boolean -> secondary Early Cutoff stops before c!
    assert.deepEqual(r2.nextTirBatch(), [MOD_B]);
    const propB = r2.recordTirResult(MOD_B, { newDeclHash: declB1, externalDeps: [MOD_A] }).settled[0];
    assert.equal(propB.earlyCutoff, true);
    assert.deepEqual(propB.newlyTirDirty, []);

    assert.deepEqual(r2.nextTirBatch(), []);
    const sum2 = r2.commit();
    assert.deepEqual(sum2.evaluatedTirModules, [MOD_A, MOD_B]);
    assert.deepEqual(sum2.hirDirtyModules, [MOD_A, MOD_B]);
    assert.deepEqual(Array.from(sum2.reusedTirModules), [MOD_C]);
    assert.deepEqual(Array.from(sum2.reusedHirModules), [MOD_C]);
  });

  it("Scenario 3: re-export chain c -> b (export * from a) -> a propagates a's declHash change through untouched b to c", () => {
    const state = new IncrementalPlanState();
    const sA1 = sha256Utf8("a-v1");
    const sB1 = sha256Utf8("b:export * from './a'");
    const sC1 = sha256Utf8("c:import { k } from './b'");
    const declA1 = sha256Utf8("a:k=3");
    const declBLocal = sha256Utf8("b:empty-local-decls");
    const declC1 = sha256Utf8("c:v1");

    // Round 1: b only re-exports a (`reExportDeps: [MOD_A]`)
    const r1 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA1 },
      { moduleKey: MOD_B, sourceHash: sB1, reExportDeps: [MOD_A] },
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
    ]);
    assert.deepEqual(r1.nextTirBatch(), [MOD_A]);
    r1.recordTirResult(MOD_A, { newDeclHash: declA1, externalDeps: [] });
    assert.deepEqual(r1.nextTirBatch(), [MOD_B]);
    r1.recordTirResult(MOD_B, { newDeclHash: declBLocal, externalDeps: [], reExportDeps: [MOD_A] });
    assert.deepEqual(r1.nextTirBatch(), [MOD_C]);
    r1.recordTirResult(MOD_C, { newDeclHash: declC1, externalDeps: [MOD_B] });
    r1.commit();

    // Round 2: a changes `export const k = 3` -> `4`; b source is completely untouched!
    const sA2 = sha256Utf8("a-v2");
    const declA2 = sha256Utf8("a:k=4");
    const r2 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA2 },
      { moduleKey: MOD_B, sourceHash: sB1, reExportDeps: [MOD_A] },
      { moduleKey: MOD_C, sourceHash: sC1, staticDeps: [MOD_B] },
    ]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_A]);
    const propA = r2.recordTirResult(MOD_A, { newDeclHash: declA2, externalDeps: [] }).settled[0];
    assert.equal(propA.earlyCutoff, false);
    assert.deepEqual(propA.newlyTirDirty, [MOD_B]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_B]);
    // Even if b's local declHash is identical, b's effective semantic declHash incorporates reExportDeps [MOD_A] and MUST propagate to c!
    const propB = r2.recordTirResult(MOD_B, { newDeclHash: declBLocal, externalDeps: [], reExportDeps: [MOD_A] }).settled[0];
    assert.equal(propB.earlyCutoff, false);
    assert.deepEqual(propB.newlyTirDirty, [MOD_C]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_C]);
    r2.recordTirResult(MOD_C, { newDeclHash: declC1, externalDeps: [MOD_B] });
    assert.deepEqual(r2.nextTirBatch(), []);

    const sum2 = r2.commit();
    assert.deepEqual(sum2.evaluatedTirModules, [MOD_A, MOD_B, MOD_C]);
    assert.deepEqual(sum2.hirDirtyModules, [MOD_A, MOD_B, MOD_C]);
    assert.equal(sum2.reusedHirModules.size, 0);
  });

  it("Scenario 4: macroDeps target declHash change invalidates macro consumer HIR without re-running consumer TIR", () => {
    const state = new IncrementalPlanState();
    // MOD_A = schema model inspected via TypeQueries during t2-macro
    // MOD_B = macro consumer (macroDeps: [MOD_A], externalDeps: [])
    // MOD_D = downstream importer of MOD_B (externalDeps: [MOD_B])
    const sA1 = sha256Utf8("schema-v1");
    const sB1 = sha256Utf8("macro-consumer-v1");
    const sD1 = sha256Utf8("downstream-v1");
    const declA1 = sha256Utf8("schema:User{id:number}");
    const declB1 = sha256Utf8("consumer:serializeUser");
    const declD1 = sha256Utf8("downstream:main");

    const r1 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA1 },
      { moduleKey: MOD_B, sourceHash: sB1 },
      { moduleKey: MOD_D, sourceHash: sD1, staticDeps: [MOD_B] },
    ]);
    // MOD_A and MOD_B have no static import edge between them -> parallel leaf batch [MOD_A, MOD_B]
    assert.deepEqual(r1.nextTirBatch(), [MOD_A, MOD_B]);
    r1.recordTirResult(MOD_A, { newDeclHash: declA1, externalDeps: [], tirSegRef: "tirA1" });
    r1.recordTirResult(MOD_B, { newDeclHash: declB1, externalDeps: [], tirSegRef: "tirB1" });
    assert.deepEqual(r1.nextTirBatch(), [MOD_D]);
    r1.recordTirResult(MOD_D, { newDeclHash: declD1, externalDeps: [MOD_B], tirSegRef: "tirD1" });
    r1.recordHirResult(MOD_A, { hirSegRef: "hirA1", macroDeps: [] });
    r1.recordHirResult(MOD_B, { hirSegRef: "hirB1", macroDeps: [MOD_A] }); // t2-macro read MOD_A!
    r1.recordHirResult(MOD_D, { hirSegRef: "hirD1", macroDeps: [] });
    r1.commit();

    // Round 2: MOD_A changes exported type surface -> MOD_B must re-run HIR Worker, skip the checker TIR, and MOD_D stays 100% reused!
    const sA2 = sha256Utf8("schema-v2");
    const declA2 = sha256Utf8("schema:User{id:number,name:string}");
    const r2 = state.beginRound([
      { moduleKey: MOD_A, sourceHash: sA2 },
      { moduleKey: MOD_B, sourceHash: sB1 },
      { moduleKey: MOD_D, sourceHash: sD1, staticDeps: [MOD_B] },
    ]);

    assert.deepEqual(r2.nextTirBatch(), [MOD_A]);
    const propA = r2.recordTirResult(MOD_A, { newDeclHash: declA2, externalDeps: [], tirSegRef: "tirA2" }).settled[0];
    assert.equal(propA.earlyCutoff, false);
    assert.deepEqual(propA.newlyTirDirty, []);
    assert.deepEqual(propA.newlyHirOnlyDirty, [MOD_B]);

    // No more TIR batches — MOD_B's TIR is reused!
    assert.deepEqual(r2.nextTirBatch(), []);
    r2.recordHirResult(MOD_B, { hirSegRef: "hirB2", macroDeps: [MOD_A] });
    const sum2 = r2.commit();

    assert.deepEqual(sum2.evaluatedTirModules, [MOD_A]);
    assert.ok(sum2.reusedTirModules.has(MOD_B));
    assert.ok(sum2.reusedTirModules.has(MOD_D));
    assert.deepEqual(sum2.hirDirtyModules, [MOD_A, MOD_B]);
    assert.deepEqual(Array.from(sum2.reusedHirModules), [MOD_D]);
    assert.equal(state.getEntry(MOD_B)?.tirSegRef, "tirB1");
    assert.equal(state.getEntry(MOD_B)?.hirSegRef, "hirB2");
  });
});
