// End to end against the real checker: the type-model gaps the Lapis probe found (// F2 / F1 / F4). Programs the back end can run are behaviour fixtures under tests/trace/own; this file covers the
// front-end side (what is accepted, what is still rejected and with which diagnostic). Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { compileSource } from "./support/front-end.mjs";

const KINDS = `
export const enum Kind { View = 1, Text = 4 }
export enum Color { Red = "red", Blue = "blue" }
export function make(k: Kind, c: Color): string { return k + ":" + c; }
`;

describe("real checker lithEmitTir: Lapis type-model gaps", () => {
  it("F2: a namespace import of a module exporting enums compiles (the namespace type has no enum members)", async () => {
    const main = `import * as K from "./kinds.js";
console.log(K.make(K.Kind.Text, K.Color.Blue));
const ns = K;
console.log(ns.make(ns.Kind.View, ns.Color.Red));
async function viaDynamic(): Promise<void> {
  const m = await import("./kinds.js");
  console.log(m.make(m.Kind.Text, m.Color.Red));
}
void viaDynamic();
`;
    const out = await compileSource(main, ({ stdClosure: true }), { "kinds.ts": KINDS });
    assert.equal(out.ok, true);
  });

  it("F1: recursive anonymous types are cyclic SEC_TYPES entries, deterministic across runs", async () => {
    const main = `type Child = string | number | null | readonly Child[];
type Tree = { value: number; children: Tree[] };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type Fn = (next: Fn | null) => number;
export function count(c: Child): number {
  if (c === null || typeof c === "string" || typeof c === "number") return 1;
  let n = 0;
  for (const k of c) n += count(k);
  return n;
}
export function sum(t: Tree): number { let s = t.value; for (const c of t.children) s += sum(c); return s; }
export const j: Json = { a: [1, "x", null], b: { c: true } };
export const f: Fn = (next) => (next === null ? 0 : 1);
console.log(count(["a", [1, ["b"]]]), sum({ value: 1, children: [] }), f(null));
`;
    const first = await compileSource(main, ({ stdClosure: true }));
    const second = await compileSource(main, ({ stdClosure: true }));
    assert.equal(first.ok, true);
    const words = (out) => [...out.tirModules].filter(([m]) => !m.startsWith("std:")).map(([, seg]) => [...seg.typeWords].join(",")).join("|");
    assert.equal(words(second), words(first), "SEC_TYPES differ between two runs");
    // some entry reaches itself (through union members, array elements, object members)
    const seg = [...first.tirModules].find(([m]) => m.endsWith("main.ts"))[1];
    const types = seg.types;
    const children = (e) => e.tag === 18 ? [e.elem] : e.tag === 21 ? e.members : e.tag === 16 ? e.members.map((m) => m.type) : [];
    const reaches = (from, to, seen = new Set()) => {
      for (const c of children(types.getType(from) ?? { tag: 0 })) {
        if (c === to) return true;
        if (!seen.has(c)) { seen.add(c); if (reaches(c, to, seen)) return true; }
      }
      return false;
    };
    let cyclic = false;
    for (let id = 1; id <= types.size && !cyclic; id++) cyclic = reaches(id, id);
    assert.ok(cyclic, "no cyclic union / array entry for Child");
  });

  it("F2: an enum object read through a namespace import as a value is still rejected", async () => {
    const main = `import * as K from "./kinds.js";
const c = K.Color;
console.log(c.Red);
`;
    await assert.rejects(compileSource(main, ({ stdClosure: true }), { "kinds.ts": KINDS }), /TSS8001[^}]*enum object used as a value/);
  });
});
