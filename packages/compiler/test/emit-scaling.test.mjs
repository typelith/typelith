// M5 LLVM IR emission deterministic complexity, caching, dead-code, and 32/64-bit equivalence tests.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CheckedNameHashes } from "../src/hir/shared/hash.ts";
import { DECL_FUNC, DECL_METHOD, DECL_FLAG_STATIC } from "../src/hir/tree/segment.ts";
import { LIT_NUMBER, LIT_STRING, TUP_REQ, TypeTable } from "../src/hir/types/types.ts";
import { encodeWtf8 } from "../src/hir/wire/wtf8.ts";
import { FK_NORMAL, MirBody, MirModule } from "../src/mir/ir/body.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { REPKEY_DEFAULT_OPEN, instanceView } from "../src/mir/optimization/m3-instantiate.ts";
import { REP_VALUE, T_JUMP, T_RETURN, VK_BLOCK_PARAM, VK_PARAM } from "../src/mir/ir/ops.ts";
import { classIndexOf, programViewOf } from "../src/mir/ir/program-view.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { FuncEmitter } from "../src/emit/functions/m5-function.ts";
import { ownRows } from "../src/emit/objects/m5-members.ts";
import { emitModuleUnit, emitProgRoot, thunkDemand } from "../src/emit/runtime/m5-program-units.ts";
import { hash16, llGlobal, llStr, sym } from "../src/emit/ir/m5-mangle.ts";
import { bindNativeApps, nativeEntriesOf } from "../src/emit/runtime/m5-native-app.ts";
import { ReleaseNumbering } from "../src/emit/ir/m5-numbering.ts";
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";
import { atomsOf, emitTypeCheckAndUnbox } from "../src/emit/functions/m5-type-check.ts";
import { UnitBuilder, staticStringDef } from "../src/emit/ir/m5-unit.ts";
import { valueCodec } from "../src/emit/ir/m5-value-codec.ts";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

function referenceLlStr(s) {
  let out = "";
  for (const ch of encodeWtf8(s)) {
    if (ch >= 0x20 && ch < 0x7f && ch !== 0x22 && ch !== 0x5c) out += String.fromCharCode(ch);
    else out += `\\${ch.toString(16).padStart(2, "0").toUpperCase()}`;
  }
  return `"${out}"`;
}

describe("M5 deterministic scaling and dead-code invariants", () => {
  it("llStr, llGlobal, staticStringDef ASCII fast-paths allocate 0 TextEncoder buffers and match WTF-8 including lone surrogates", () => {
    const samples = [
      "",
      "lithfn_0123456789abcdef",
      "demo:src/main.ts#MyClass.method$1",
      'quote"backslash\\newline\nnul\x00tab\tdel\x7ftilde~space ',
      "中文🚀Café",
      "lone-high-\ud800-lone-low-\udfff-pair-\ud83d\ude80-end",
    ];
    for (const s of samples) {
      assert.equal(llStr(s), referenceLlStr(s), `llStr mismatch on ${JSON.stringify(s)}`);
      assert.equal(llGlobal(s), `@${referenceLlStr(s)}`);
    }

    let encodeCalls = 0;
    const origEncode = TextEncoder.prototype.encode;
    TextEncoder.prototype.encode = function (s) {
      encodeCalls++;
      return origEncode.call(this, s);
    };
    try {
      for (let i = 0; i < 200; i++) {
        llStr(`lith_sym.${i}`);
        llGlobal(`lithfn_deadbeef${i}`);
        const def = staticStringDef(`@str.${i}`, `hello "world" \\ ${i}\n\x00\x7f`, "private unnamed_addr");
        assert.ok(def.includes('c"hello \\22world\\22 \\5C '));
        assert.ok(def.includes("\\0A\\00\\7F\""));
      }
    } finally {
      TextEncoder.prototype.encode = origEncode;
    }
    assert.equal(encodeCalls, 0, "ASCII llStr/llGlobal/staticStringDef must bypass TextEncoder");
  });

  it("hash16 memoizes verified symbol digests without re-hashing", () => {
    let underlyingHashes = 0;
    const origHash = CheckedNameHashes.prototype.hash;
    CheckedNameHashes.prototype.hash = function (k) {
      underlyingHashes++;
      return origHash.call(this, k);
    };
    try {
      const freshKey = "hs4:unique-key-for-hash16-cache-probe#fn";
      const expected = hash16(freshKey);
      assert.equal(underlyingHashes, 1);
      for (let i = 0; i < 100; i++) {
        assert.equal(hash16(freshKey), expected);
      }
      assert.equal(underlyingHashes, 1, "repeated hash16 calls must hit Map cache");
    } finally {
      CheckedNameHashes.prototype.hash = origHash;
    }
  });

  it("m5-type-check caches atomsOf and intRuns without optional-flag cache pollution on 64-bit and 32-bit targets", () => {
    const table = new TypeTable();
    const str = table.internString();
    const bool = table.internBoolean();
    const nul = table.internNull();
    const tup = table.internTuple([{ kind: TUP_REQ, type: str }, { kind: TUP_REQ, type: bool }], false);
    const strLits = ["red", "green", "blue", "yellow", "cyan", "magenta"].map((value) => table.internLit({ kind: LIT_STRING, value }));
    const uComplex = table.internUnion([str, bool, nul, tup, ...strLits]);
    const intMembers = [];
    for (let i = 0; i < 24; i++) intMembers.push(table.internLit({ kind: LIT_NUMBER, value: i < 12 ? i : 50 + i }));
    const uInts = table.internUnion(intMembers);

    let getTypeCalls = 0;
    const proxyTypes = {
      getType(id) {
        getTypeCalls++;
        return table.getType(id);
      },
    };

    assert.equal(atomsOf(proxyTypes, uComplex).undef, false);
    const firstExpansionReads = getTypeCalls;
    assert.ok(firstExpansionReads > 0);

    let sortCalls = 0;
    const origSort = Array.prototype.sort;
    Array.prototype.sort = function (...args) {
      sortCalls++;
      return origSort.apply(this, args);
    };
    try {
      for (const width of [64, 32]) {
        const cg = new CodeGen(new UnitBuilder(`tc_${width}`, loadAbiManifest(checkoutAbi, width)));
        cg.startLabel("entry");
        for (let k = 0; k < 50; k++) {
          emitTypeCheckAndUnbox(cg, proxyTypes, "%v", REP_VALUE, uComplex, REP_VALUE, true);
          emitTypeCheckAndUnbox(cg, proxyTypes, "%v", REP_VALUE, uComplex, REP_VALUE, false);
          emitTypeCheckAndUnbox(cg, proxyTypes, "%v", REP_VALUE, uInts, REP_VALUE, k % 2 === 1);
        }
        if (width === 32) {
          const ir32 = cg.lines.join("\n");
          assert.doesNotMatch(ir32, /i64 %v|inttoptr i64|icmp uge i64/);
        }
      }
    } finally {
      Array.prototype.sort = origSort;
    }

    assert.equal(atomsOf(proxyTypes, uComplex).undef, false, "optional check must not mutate cached TypeAtoms.undef");
    // Only uComplex and uInts were expanded once each (plus single top-level tag checks for numberTarget).
    assert.ok(getTypeCalls < firstExpansionReads + 350, `expected O(1) cached guard expansion, got ${getTypeCalls}`);
    assert.equal(sortCalls, 1, "integer literal runs must be sorted once per cached literal array");
  });

  it("ownRows caches ownKeySet per (nativeClasses, ClassView) in O(C*F + P*C)", () => {
    const types = new TypeTable();
    const unk = types.internUnknown();
    let fieldReads = 0;
    const classes = [];
    for (let c = 0; c < 60; c++) {
      const rawFields = Array.from({ length: 20 }, (_, f) => ({
        name: `prop_${c}_${f}`,
        ownerDef: `m#C${c}`,
        slot: f + 1,
        ordinal: f,
        type: unk,
        mixed: false,
        mayBeUninitialized: false,
        hidden: f === 0,
        inherited: undefined,
        narrowStorage: false,
      }));
      const index = classIndexOf(rawFields, [], []);
      const fields = new Proxy(rawFields, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && /^\d+$/.test(prop)) fieldReads++;
          return Reflect.get(target, prop, receiver);
        },
      });
      classes.push({
        cls: { defKey: `m#C${c}`, moduleKey: "m", name: `C${c}`, superDef: undefined, fields, ctorDefKey: undefined, methods: [], accessors: [], literalKeys: undefined, index },
        typeId: 21 + c,
        pre: c,
        preEnd: c + 1,
      });
    }
    const input = {
      view: { types, canonical: (d) => d, stdPrototypeMethod: () => undefined },
      classes,
      shapes: [],
      closures: [],
      classValueClosures: [],
      classValues: new Map(),
      globalSlot: new Map(),
      nativeClasses: new Map(),
    };
    for (let p = 0; p < 60; p++) {
      assert.equal(ownRows(input, `prop_${p}_3`).length, 1);
      assert.equal(ownRows(input, `prop_${p}_0`).length, 0); // hidden field
    }
    assert.equal(fieldReads, 60 * 20, "each class's fields must be scanned exactly once across all 120 ownRows queries");
  });

  it("bindNativeApps and nativeEntriesOf index methods and module buckets in O(K) / O(E + M)", () => {
    const types = new TypeTable();
    const fnTy = types.internFunc([{ typeParams: [], thisType: 0, params: [], returnType: types.internNumber() }]);
    const K = 100;
    const rawStatic = [];
    const rawMethods = [];
    const declMap = new Map();
    const fns = [];
    for (let i = 0; i < K; i++) {
      const sDef = `nat#Host.s${i}`;
      const mDef = `nat#Host.m${i}`;
      const sDecl = { defKey: sDef, moduleKey: "nat", kind: DECL_METHOD, flags: DECL_FLAG_STATIC, entryExport: true, type: fnTy };
      const mDecl = { defKey: mDef, moduleKey: "nat", kind: DECL_METHOD, flags: 0, entryExport: true, type: fnTy };
      declMap.set(sDef, sDecl);
      declMap.set(mDef, mDecl);
      rawStatic.push({ name: `s${i}`, decl: sDecl });
      rawMethods.push({ name: `m${i}`, defKey: mDef, ownerDef: "nat#Host", isStatic: false, isPrivate: false, isAbstract: false });
      fns.push({ module: "lith:native:bench", symbol: `sym_s${i}`, name: `s${i}`, paramKinds: [], resultKind: "number", className: "Host", isStatic: true, isCtor: false });
      fns.push({ module: "lith:native:bench", symbol: `sym_m${i}`, name: `m${i}`, paramKinds: [], resultKind: "number", className: "Host", isStatic: false, isCtor: false });
    }
    let staticScans = 0;
    let instanceScans = 0;
    const proxiedStatic = new Proxy(rawStatic, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) staticScans++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxiedMethods = new Proxy(rawMethods, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) instanceScans++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const clsView = {
      defKey: "nat#Host",
      moduleKey: "nat",
      name: "Host",
      superDef: undefined,
      fields: [],
      ctorDefKey: undefined,
      methods: proxiedMethods,
      accessors: [],
      literalKeys: undefined,
      index: classIndexOf([], rawMethods, []),
    };
    let staticMembersCalls = 0;
    let declCalls = 0;
    const view = {
      makesErrors: () => false,
      types,
      canonical: (d) => d,
      decl: (d) => {
        declCalls++;
        return declMap.get(d);
      },
      allClasses: () => [clsView],
      classInfo: (d) => (d === "nat#Host" ? clsView : undefined),
      staticMembers: () => {
        staticMembersCalls++;
        return proxiedStatic;
      },
    };
    const bound = bindNativeApps(
      view,
      fns,
      [{ module: "lith:native:bench", name: "Host", dataOffset: 16, fields: [] }],
      (s) => (s === "lith:native:bench" ? "nat" : undefined),
    );
    assert.equal(bound.entries.size, 2 * K);
    assert.equal(staticMembersCalls, 1);
    assert.equal(staticScans, K);
    assert.equal(instanceScans, 0, "instance methods come from the class view's own index");

    declCalls = 0;
    assert.equal(nativeEntriesOf(view, bound, "nat").length, 2 * K);
    for (let m = 0; m < 80; m++) {
      assert.equal(nativeEntriesOf(view, bound, `user:mod${m}.ts`).length, 0);
    }
    assert.equal(declCalls, 2 * K, "nativeEntriesOf must group once in O(E), not O(M * E)");
  });

  it("FuncEmitter emits 0-predecessor phi definitions for MIR-reachable unwind handlers without throwing LLVM edges", () => {
    const types = new TypeTable();
    const unk = types.internUnknown();
    const fnTy = types.internFunc([{ typeParams: [], thisType: 0, params: [{ name: "x", type: unk, flags: 0 }], returnType: unk }]);
    const view = { types, decl: () => ({ type: fnTy, kind: DECL_FUNC, flags: 0 }), canonical: (d) => d, makesErrors: () => false };
    const mod = new MirModule("test:unwind", types);
    const body = new MirBody();

    const p0 = body.newValue(VK_PARAM, unk, 0);
    body.setValueRep(p0, REP_VALUE);

    const bEntry = body.newBlockIn(-1);
    const bHandler = body.newBlockIn(-1);
    const bGuarded = body.newBlockIn(bHandler);
    const bJoin = body.newBlockIn(-1);

    const vEx = body.newValue(VK_BLOCK_PARAM, unk, bHandler, 0);
    body.setValueRep(vEx, REP_VALUE);
    body.setBlockParams(bHandler, [vEx]);

    const vOut = body.newValue(VK_BLOCK_PARAM, unk, bJoin, 0);
    body.setValueRep(vOut, REP_VALUE);
    body.setBlockParams(bJoin, [vOut]);

    body.setTerm(bEntry, T_JUMP, -1, body.encodeEdge({ target: bGuarded, args: [] }), -1);
    body.setTerm(bGuarded, T_JUMP, -1, body.encodeEdge({ target: bJoin, args: [p0] }), -1);
    body.setTerm(bHandler, T_JUMP, -1, body.encodeEdge({ target: bJoin, args: [vEx] }), -1);
    body.setTerm(bJoin, T_RETURN, vOut, -1, -1);

    const inst = {
      defKey: "test:unwind#f",
      module: mod,
      func: { body, kind: FK_NORMAL, coroStep: false, hasSelf: false, usesThis: false, env: -1, params: [p0], localSlots: [], retType: unk },
    };

    const llvm = openLlvm();
    try {
      for (const width of [64, 32]) {
        const unit = new UnitBuilder(`uw_${width}`, loadAbiManifest(checkoutAbi, width));
        new FuncEmitter(unit, view, inst).emit(false);
        const ir = unit.finish("").llText;
        const word = width === 32 ? "i32" : "i64";
        assert.ok(ir.includes(`%v${vEx} = phi ${word} `), `expected 0-predecessor phi definition in ${width}-bit IR`);
        const parsed = llvm.parse(Buffer.from(ir), `uw_${width}.ll`);
        try {
          parsed.verify();
        } finally {
          parsed.dispose();
        }
      }
    } finally {
      llvm.close();
    }
  });

  it("FuncEmitter Phi incoming index scales linearly O(B+E) with 0 params.indexOf calls", async () => {
    async function countForDiamonds(diamonds) {
      const paramDecls = Array.from({ length: 24 }, (_, k) => `p${k}: number`).join(", ");
      const lines = [`export function chain(${paramDecls}): number {`, "  let acc = p0;"];
      for (let d = 0; d < diamonds; d++) {
        lines.push(`  if (p${d % 24} > ${d}) { acc = acc + p${(d * 3) % 24}; } else { acc = acc - p${(d * 5) % 24}; }`);
      }
      lines.push("  return acc;", "}");
      const fe = await compileSource(lines.join("\n"));
      const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
      const { instances } = lowerProgramDev(view, fe.hirModules).find((m) => m.mir1.moduleKey === "demo:main.ts");
      const inst = instances.find((i) => i.defKey.endsWith("#chain"));
      const body = inst.func.body;
      let edgesCalls = 0;
      const origEdges = body.edges.bind(body);
      body.edges = (b) => {
        edgesCalls++;
        return origEdges(b);
      };
      let indexOfCalls = 0;
      const origIndexOf = inst.func.params.indexOf;
      inst.func.params.indexOf = function (...args) {
        indexOfCalls++;
        return origIndexOf.apply(this, args);
      };
      const unit = new UnitBuilder("phi_scale", loadAbiManifest(checkoutAbi, 64));
      new FuncEmitter(unit, view, inst).emit(false);
      assert.equal(indexOfCalls, 0);
      return edgesCalls;
    }

    const e30 = await countForDiamonds(30);
    const e120 = await countForDiamonds(120);
    assert.ok(e120 / e30 <= 4.1, `expected O(B+E) <= 4.1x for 4x blocks, got ${e30} -> ${e120}`);
  });

  it("closed-world emitModuleUnit skips localClosures rescan, preserves #private.bind, caches null fieldPredicate & short definedSet keys across 32/64-bit", async () => {
    const src = `
      class BaseBox {
        anyA: unknown = 1;
        anyB: unknown = "x";
        label(): string { return "base"; }
      }
      class SubBox extends BaseBox {
        anyC: unknown = true;
        #privAdd(x: number): number { return x + 10; }
        makeAdder(): (x: number) => number { return this.#privAdd.bind(this); }
      }
      export function entry(): number {
        const s = new SubBox();
        const f = s.makeAdder();
        return ("anyA" in (s as object)) ? f(5) : 0;
      }
      console.log(entry(), new SubBox().label());
    `;
    const fe = await compileSource(src, { stdClosure: true });
    const baseView = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules, fe.std?.index.lib, fe.std?.index.methodValueLang);
    const mods = releaseLowering()(baseView, fe.hirModules);
    const closedBase = instanceView(baseView, mods);

    let allClassesCalls = 0;
    const trackedView = {
      ...closedBase,
      allClasses: (m) => {
        allClassesCalls++;
        return closedBase.allClasses(m);
      },
    };

    const allInstances = mods.flatMap((m) => m.instances).filter((i) => trackedView.reachableDefs.has(trackedView.canonical(i.defKey)));
    const demand = thunkDemand(trackedView, allInstances);
    allClassesCalls = 0;

    for (const width of [64, 32]) {
      const rt = loadAbiManifest(checkoutAbi, width);
      const numbering = new ReleaseNumbering(trackedView, new Map(), valueCodec(width));
      const byMod = new Map();
      for (const inst of allInstances) {
        let list = byMod.get(inst.module);
        if (list === undefined) byMod.set(inst.module, (list = []));
        list.push(inst);
      }

      const units = [];
      let emitInstsScans = 0;
      for (const { mir1 } of mods) {
        const modInstances = byMod.get(mir1) ?? [];
        const origFns = modInstances.map((inst) => {
          const b = inst.func.body;
          const orig = b.instsOf.bind(b);
          let calls = 0;
          b.instsOf = (blk) => {
            calls++;
            emitInstsScans++;
            return orig(blk);
          };
          return { b, orig, inst, getCalls: () => calls };
        });
        try {
          units.push(emitModuleUnit(trackedView, mir1, modInstances, rt, undefined, { demand, numbering }));
          for (const item of origFns) {
            // FuncEmitter.emit visits reachable blocks once (<= blockCount); a second referencesOf scan would double it.
            assert.ok(item.getCalls() <= item.b.blockCount, `${item.inst.defKey} scanned ${item.getCalls()} > ${item.b.blockCount} blocks`);
          }
        } finally {
          for (const item of origFns) item.b.instsOf = item.orig;
        }
      }
      assert.ok(emitInstsScans > 0);
      if (width === 64) {
        // ReleaseNumbering calls allClasses() once, and classesOfModule caches across all M modules in 1 call.
        assert.equal(allClassesCalls, 2);
      }

      const mainUnit = units.find((u) => u.llText.includes('source_filename = "demo:main.ts"'));
      assert.ok(mainUnit);
      const privInst = (byMod.get(mods.find((m) => m.mir1.moduleKey === "demo:main.ts").mir1) ?? []).find((i) => i.defKey.includes("#privAdd"));
      assert.ok(privInst, "expected #privAdd instance");
      const privThunk = sym.cthunk(trackedView.canonical(privInst.defKey), REPKEY_DEFAULT_OPEN);
      assert.ok(demand.has(privThunk), "thunkDemand must include #privAdd closure thunk");
      assert.ok(mainUnit.symbols.definedFunctions.includes(privThunk), "closed-world emitModuleUnit must still emit #privAdd closure thunk");

      let maxDefinedSymbolLen = 0;
      const origDefineGlobal = UnitBuilder.prototype.defineGlobal;
      UnitBuilder.prototype.defineGlobal = function (symbol, text) {
        if (symbol.length > maxDefinedSymbolLen) maxDefinedSymbolLen = symbol.length;
        return origDefineGlobal.call(this, symbol, text);
      };
      let rootAllClassesCalls = 0;
      const rootBase = {
        ...closedBase,
        allClasses: (m) => {
          rootAllClassesCalls++;
          return closedBase.allClasses(m);
        },
      };
      try {
        const roots = emitProgRoot({
          view: rootBase,
          numbering,
          layoutHash: 1n,
          layoutSymbol: "lith_layout_v1",
          modules: mods.map((m) => m.mir1.moduleKey),
          units: units.map((u) => u.symbols),
          rt,
        });
        assert.equal(roots.length, 4);
      } finally {
        UnitBuilder.prototype.defineGlobal = origDefineGlobal;
      }
      assert.equal(rootAllClassesCalls, 1, "emitProgRoot overrideProgramView must cache filtered allClasses()");
      assert.ok(maxDefinedSymbolLen <= 120, `definedSet must store symbol names only, got max length ${maxDefinedSymbolLen}`);
    }
  });
});
