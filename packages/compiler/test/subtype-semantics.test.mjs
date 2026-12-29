// The subtype rules agree with the value semantics the Lean proofs check
// (formal/LithFormal/EngineTypes/SubtypeSemRules.lean, checker_denotes_sound), and the generated checker stays linear.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ADMITS_BOOLEAN, ADMITS_STRING, MEM_OPTIONAL, MEM_READONLY, OBJ_ADMITS_SHIFT, TUP_REQ, TypeTable,
} from "../src/hir/types/types.ts";
import { makeDefKey, makeModuleKey } from "../src/hir/ids.ts";
import { createTableContext } from "../src/hir/types/template-match.ts";
import { classifyConvert, isSubtypeOf } from "../src/hir/types/subtype-driver.ts";

describe("subtype rules tied to the value semantics", () => {
  it("A1: a capture cell is an object even when its mutable contents are unknown", () => {
    const t = new TypeTable();
    const unknown = t.internUnknown();
    const cell = t.internBox(unknown);
    const object = t.internObjectKeyword();
    assert.equal(isSubtypeOf(t, cell, object), true);
    assert.equal(classifyConvert(t, cell, object), "widen");
    assert.equal(isSubtypeOf(t, unknown, object), false);
    assert.equal(isSubtypeOf(t, t.internUndefined(), cell), false);
    assert.equal(isSubtypeOf(t, t.internBox(t.internBoolean()), cell), false);
  });

  it("A1: primitive and structural inhabitants survive interface expansion", () => {
    const t = new TypeTable();
    const def = makeDefKey(makeModuleKey("app", "a1.ts"), "BooleanLike");
    const members = [{ name: "valueOf", type: t.internUnknown(), flags: MEM_READONLY }];
    const body = t.internObject({ members, flags: ADMITS_BOOLEAN << OBJ_ADMITS_SHIFT });
    const iface = t.internIface(def, [], ADMITS_BOOLEAN);
    const ctx = createTableContext(t, { expandIface: d => d === def ? body : undefined });
    assert.equal(isSubtypeOf(ctx, t.internBoolean(), iface), true);
    assert.equal(isSubtypeOf(ctx, t.internNumber(), iface), false);
    assert.equal(isSubtypeOf(ctx, t.internObject({ members }), iface), true);
    assert.equal(isSubtypeOf(ctx, iface, body), true);
    assert.equal(isSubtypeOf(ctx, body, iface), true);
    assert.equal(isSubtypeOf(ctx, iface, t.internObjectKeyword()), false);
  });

  it("an interface admits a primitive its expansion does not: the conversion is checked", () => {
    const t = new TypeTable();
    const num = t.internNumber();
    const def = makeDefKey(makeModuleKey("app", "sized.ts"), "Sized");
    // `interface Sized<T> { readonly length: T }`: a string is a `Sized<number>`, but the expansion keeps the mask of the declaration.
    const members = [{ name: "length", type: num, flags: MEM_READONLY }];
    const expansion = t.internObject({ members });
    const written = t.internObject({ members, flags: ADMITS_STRING << OBJ_ADMITS_SHIFT });
    const sized = t.internIface(def, [num], ADMITS_STRING);
    const bare = t.internIface(def, [t.internBoolean()], 0);
    const flag = t.internObject({ members: [{ name: "length", type: t.internBoolean(), flags: MEM_READONLY }] });
    const ctx = createTableContext(t, { expandIface: (d, args) => d !== def ? undefined : args[0] === num ? expansion : flag });
    assert.equal(isSubtypeOf(ctx, t.internString(), sized), true);
    assert.equal(isSubtypeOf(ctx, t.internString(), expansion), false);
    assert.equal(isSubtypeOf(ctx, sized, expansion), false);
    assert.equal(classifyConvert(ctx, sized, expansion), "check");
    // A target the program writes itself has the mask of its own members and still takes the interface unchecked.
    assert.equal(isSubtypeOf(ctx, sized, written), true);
    assert.equal(isSubtypeOf(ctx, expansion, sized), true);
    // An interface that admits no primitive converts to its expansion as before.
    assert.equal(isSubtypeOf(ctx, bare, flag), true);
  });

  it("①: an optional target member absent from an open source row is not covered", () => {
    const t = new TypeTable();
    const str = t.internString();
    const num = t.internNumber();
    const source = t.internObject({ members: [{ name: "b", type: str }] });
    const target = t.internObject({ members: [{ name: "a", type: num, flags: MEM_OPTIONAL }, { name: "b", type: str }] });
    // `{ a: string; b: string }` is a `{ b: string }`: its `a` would reach the target unchecked.
    assert.equal(isSubtypeOf(t, source, target), false);
    assert.equal(classifyConvert(t, source, target), "check");
    assert.equal(isSubtypeOf(t, target, source), true);
    // A string index whose values fit the member still covers it; one whose values do not, does not.
    const numDict = t.internObject({ members: [], stringIndex: { valueType: num, readonly: true } });
    const optNum = t.internObject({ members: [{ name: "a", type: num, flags: MEM_OPTIONAL | MEM_READONLY }] });
    assert.equal(isSubtypeOf(t, numDict, optNum), true);
    const strDict = t.internObject({ members: [], stringIndex: { valueType: str, readonly: true } });
    assert.equal(isSubtypeOf(t, strDict, optNum), false);
  });

  it("② / Model M-Open: a rest element against optional or trailing args preserves soundness", () => {
    const t = new TypeTable();
    const num = t.internNumber();
    const unk = t.internUnknown();
    const undef = t.internUndefined();
    const restNum = t.internFunc([{ params: [{ type: t.internArray(num), rest: true }], returnType: num }]);
    const restUnk = t.internFunc([{ params: [{ type: t.internArray(unk), rest: true }], returnType: num }]);
    const restMaybe = t.internFunc([{ params: [{ type: t.internArray(t.internUnion([num, undef])), rest: true }],
      returnType: num }]);
    const optional = t.internFunc([{ params: [{ type: num, optional: true }], returnType: num }]);
    const required = t.internFunc([{ params: [{ type: num }], returnType: num }]);
    const optPlusRestNum = t.internFunc([{ params: [{ type: num, optional: true }, { type: t.internArray(num), rest: true }],
      returnType: num }]);
    // Omitting optional param passes undefined into rest: number[]
    assert.equal(isSubtypeOf(t, restNum, optional), false);
    assert.equal(classifyConvert(t, restNum, optional), "check");
    // Model M-Open: extra trailing args on non-rest target would reach rest: number[] unchecked
    assert.equal(isSubtypeOf(t, restNum, required), false);
    assert.equal(isSubtypeOf(t, restUnk, required), true);
    assert.equal(isSubtypeOf(t, restUnk, optional), true);
    // Rest-to-rest target constrains trailing args: the rule still blocks number[], allows (number | undefined)[]
    assert.equal(isSubtypeOf(t, restNum, optPlusRestNum), false);
    assert.equal(isSubtypeOf(t, restMaybe, optPlusRestNum), true);
  });

  it("/ T8-BI: single-member enums, callable rows, bare this, and void returns", () => {
    const t = new TypeTable();
    const num = t.internNumber();
    const str = t.internString();
    const unk = t.internUnknown();
    const tVoid = t.internVoid();
    const mod = makeModuleKey("app", "m.ts");
    const defTok = makeDefKey(mod, "Tok");
    const tokMembers = [
      { name: "Eof", kind: 2, numValue: 0 },
      { name: "Number", kind: 2, numValue: 1 },
    ];
    const tokWhole = t.internEnum(defTok, tokMembers, "");
    const tokNum = t.internEnum(defTok, tokMembers, "Number");
    assert.equal(isSubtypeOf(t, tokNum, t.internLitNumber(1)), true);
    assert.equal(isSubtypeOf(t, tokNum, t.internLitNumber(2)), false);
    assert.equal(isSubtypeOf(t, tokNum, num), true);
    assert.equal(isSubtypeOf(t, tokWhole, num), true);
    assert.equal(isSubtypeOf(t, tokWhole, t.internLitNumber(1)), false);

    const defMode = makeDefKey(mod, "Mode");
    const modeMembers = [
      { name: "Fast", kind: 1, strValue: "fast" },
      { name: "Safe", kind: 1, strValue: "safe" },
    ];
    const modeFast = t.internEnum(defMode, modeMembers, "Fast");
    assert.equal(isSubtypeOf(t, modeFast, t.internLitString("fast")), true);
    assert.equal(isSubtypeOf(t, modeFast, t.internLitString("safe")), false);
    const tpl = t.internTemplate("m_", [{ type: modeFast, literal: "" }]);
    assert.equal(isSubtypeOf(t, tpl, t.internLitString("m_fast")), true);
    assert.equal(isSubtypeOf(t, tpl, t.internLitString("m_safe")), false);

    // .func <: .object must reject targets with optional static properties (closure may carry arbitrary own props)
    const fn = t.internFunc([{ params: [], returnType: num }]);
    const callOnlyObj = t.internObject({ members: [], callSignatures: [{ params: [], returnType: num }] });
    const callWithOptProp = t.internObject({
      members: [{ name: "tag", type: num, flags: MEM_OPTIONAL }],
      callSignatures: [{ params: [], returnType: num }],
    });
    assert.equal(isSubtypeOf(t, fn, callOnlyObj), true);
    assert.equal(isSubtypeOf(t, fn, callWithOptProp), false);

    // bare `this` only widens from `this: unknown` or absent `this`
    const fnThisNum = t.internFunc([{ params: [], returnType: tVoid }], num);
    const fnThisUnk = t.internFunc([{ params: [], returnType: tVoid }], unk);
    const fnBare = t.internFunc([{ params: [], returnType: tVoid }]);
    assert.equal(isSubtypeOf(t, fnThisNum, fnBare), false);
    assert.equal(isSubtypeOf(t, fnThisUnk, fnBare), true);

    // `() => void` may hold any return value (via `() => number <: () => void`), so it is not `<: () => void | string`
    const fnRetVoid = t.internFunc([{ params: [], returnType: tVoid }]);
    const fnRetVoidOrStr = t.internFunc([{ params: [], returnType: t.internUnion([tVoid, str]) }]);
    assert.equal(isSubtypeOf(t, fnRetVoid, fnRetVoidOrStr), false);
  });

  it("F11: a row that admits strings and the member-less row are not disjoint from primitives", () => {
    const t = new TypeTable();
    const str = t.internString();
    const num = t.internNumber();
    const lengthRow = t.internObject({
      members: [{ name: "length", type: num, flags: MEM_READONLY }], flags: ADMITS_STRING << OBJ_ADMITS_SHIFT,
    });
    const both = t.internIntersection([t.internUnion([str, num]), lengthRow]);
    assert.equal(isSubtypeOf(t, both, t.internNever()), false);
    // A row that admits strings holds strings, so it is not an `object` keyword value; a plain row is.
    assert.equal(isSubtypeOf(t, lengthRow, t.internObjectKeyword()), false);
    assert.equal(isSubtypeOf(t, t.internObject({ members: [{ name: "length", type: num }] }), t.internObjectKeyword()), true);
    // `{}` (no members, no index) holds `number`: the `number` arm of `(number | { x: number }) & {}` stays.
    const xRow = t.internObject({ members: [{ name: "x", type: num }] });
    const empty = t.internObject({ members: [] });
    const mixed = t.internIntersection([t.internUnion([num, xRow]), empty]);
    assert.equal(isSubtypeOf(t, mixed, xRow), false);
    // A plain `void` parameter takes any argument: only `void` and `unknown` may stand for it.
    const taking = type => t.internFunc([{ params: [{ type }], returnType: num }]);
    const nothing = t.internVoid();
    assert.equal(isSubtypeOf(t, taking(t.internUnion([num, nothing])), taking(nothing)), false);
    assert.equal(isSubtypeOf(t, taking(t.internUnknown()), taking(nothing)), true);
    assert.equal(isSubtypeOf(t, taking(nothing), taking(num)), true);
    // A row with a member is still disjoint from a primitive: the `number` arm drops.
    const tagged = t.internObject({ members: [{ name: "kind", type: t.internLitString("a") }] });
    const tagMix = t.internIntersection([t.internUnion([num, xRow]), tagged]);
    assert.equal(isSubtypeOf(t, tagMix, xRow), true);
  });
});

describe("/ F14: the generated checker is linear on long lists", () => {
  const N = 10_000;
  /** `make(n)` gives a table and two types of `n` parts, the first a subtype of the second. */
  function checkLongSubtype(make, kind) {
    const long = make(N), short = make(N / 10);
    // Warm the generated search and replay loops before timing. Check every
    // answer, including cold calls, so a later success cannot hide a bad one.
    const check = ([t, sub, sup], times) => { for (let i = 0; i < times; i++) assert.equal(isSubtypeOf(t, sub, sup), true); };
    check(long, 5);
    check(short, 50);
    // node --test runs this file in its own process. Charge all its CPU (including V8 workers). A busy machine makes the same
    // work cost more, so the two sizes are timed in turn and compared: the same number of parts, at once or in ten pieces.
    const cost = (types, times) => { const start = process.cpuUsage(); check(types, times); const { user, system } = process.cpuUsage(start); return user + system; };
    const once = [], pieces = [];
    for (let i = 0; i < 5; i++) { once.push(cost(long, 3)); pieces.push(cost(short, 30)); }
    assert.equal(isSubtypeOf(long[0], long[2], long[1]), false);
    // Linear is about 1, quadratic 10.
    assert.ok(Math.min(...once) < 4 * Math.min(...pieces), `${kind} subtype CPU µs: ${once.join(", ")} at once, ${pieces.join(", ")} in ten pieces`);
  }

  it("10,000-element readonly tuple `[\"x\" x N] <: readonly [string x N]`", () => {
    checkLongSubtype(n => {
      const t = new TypeTable(), x = t.internLitString("x"), str = t.internString();
      return [t, t.internTuple(Array.from({ length: n }, () => ({ kind: TUP_REQ, type: x })), true),
        t.internTuple(Array.from({ length: n }, () => ({ kind: TUP_REQ, type: str })), true)];
    }, "tuple");
  });

  it("10,000-parameter function subtype", () => {
    checkLongSubtype(n => {
      const t = new TypeTable(), x = t.internLitString("x"), str = t.internString(), returnType = t.internVoid();
      const taking = type => t.internFunc([{ params: Array.from({ length: n }, () => ({ type })), returnType }]);
      return [t, taking(str), taking(x)];
    }, "function");
  });
});
