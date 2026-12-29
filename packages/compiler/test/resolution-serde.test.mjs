import assert from "node:assert/strict";
import test from "node:test";
import { caseModules } from "./support/case-binary.mjs";

// Module-level programs, one dev and one release build.
const programs = {
  noWireValue: `import { json, cbor, encode } from "lith:serde";
try { console.log(encode<(string | undefined)[]>(cbor, ["a", undefined])); } catch (e) { console.log(String(e)); }
try { console.log(encode<number | undefined>(json, undefined)); } catch (e) { console.log(String(e)); }
console.log(encode<(number | undefined)[]>(json, [42]));
`,
  countedGetter: `import { cbor, encode } from "lith:serde";
interface Mixed { x: number | undefined; [k: string]: number | undefined }
let reads = 0;
const value = { get x(): number | undefined { reads++; return reads === 1 ? 7 : undefined; } };
function bytes(b: Uint8Array): string { return Array.from(b).join(","); }
console.log(bytes(encode<Mixed>(cbor, value)), reads);
`,
  codecFormat: `import { codec, json } from "lith:serde";
class Shift {
  offset: number;
  constructor(n: number) { this.offset = n; }
  reader(text: string) { return json.reader(String(Number(text) + this.offset)); }
}
let fmt = new Shift(1);
const c = codec<number, string>(fmt);
fmt = new Shift(10);
console.log(c.decode("5"));
`,
  snapshotGetters: `import { cbor, encode } from "lith:serde";
interface Mixed { x: number; [k: string]: number | undefined }
let reads = 0;
const value = { x: 1, get y(): number { return ++reads; } };
function bytes(b: Uint8Array): string { return Array.from(b).join(","); }
console.log(bytes(encode<Mixed>(cbor, value)), reads);
`,
  discriminant: `import { json, encode } from "lith:serde";
type Choice = { kind: "a"; x: number } | { kind: "b"; y: number };
let reads = 0;
const value = { get kind(): "b" { reads++; return "b"; }, y: 3 };
console.log(encode<Choice>(json, value), reads);
`,
};
const built = [caseModules(programs), caseModules(programs, { args: ["--release"] })];
function both(name, expected) {
  for (const program of built) assert.equal(program.output(name).trim(), expected);
}

test("undefined outside a field has no wire value, including a single remaining union arm", () => both("noWireValue", "SerdeError: $ expected wire value at 0\nSerdeError: $ expected wire value at 0\n[42]"));

test("a definite CBOR map counts and writes the same getter result", () => both("countedGetter", "161,97,120,7 1"));

test("codec captures the current value of a mutable format variable", () => both("codecFormat", "6"));

test("a definite CBOR map snapshots dynamic getters when filtering undefined entries", () => both("snapshotGetters", "162,97,120,1,97,121,1 1"));

test("union dispatch and the selected writer share the discriminant", () => both("discriminant", '{"kind":"b","y":3} 1'));
