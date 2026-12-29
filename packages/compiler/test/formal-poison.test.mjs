// Exercise the release pipeline and linked runtime with the same program as the Node oracle.
// One dev and one release binary, a process per case (support/case-binary.mjs).
import { program, words } from "./numeric-vectors.mjs";
import { caseBinary } from "./support/case-binary.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const inputs = ["-0", "0", "-1", "1", "0 / 0", "1 / 0", "-1 / 0", "5e-324", "-5e-324",
  "2147483648", "-2147483649", "4294967295", "9007199254740991", "9007199254740992"];
const observations = program.indexOf("halves[0] =");

const programs = {
  probe: `
function probe(x: number): void {
  const a: number[] = [x];
  console.log(1 / (a[0]! + -0) === 1 / x);
  console.log(1 / (a[0]! - 0) === 1 / x);
  console.log((x | 0) === (x >>> 0));
  console.log(((x | 0) * 4194303 | 0) === (x | 0));
}
export function run() {
${inputs.map(x => `  probe(${x});`).join("\n")}
}
`,
  signaling: `
const bytes = new ArrayBuffer(8);
const words = new Uint32Array(bytes);
const numbers = new Float64Array(bytes);
function plus(x: number): number { return x + -0; }
function minus(x: number): number { return x - 0; }
export function run() {
  words[0] = 1;
  words[1] = 0x7ff00000;
  const x = numbers[0]!;
  numbers[0] = x;
  console.log(words[1], words[0]);
  numbers[0] = plus(x);
  console.log(words[1], words[0]);
  numbers[0] = minus(x);
  console.log(words[1], words[0]);
}
`,
  entries: `
type Row = { readonly first: number; second?: number | undefined };
export function run() {
  const arr: (number | string)[] = [-0, NaN, -Infinity];
  const alias = arr;
  arr[3] = "ext";
  console.log(1 / (alias[0] as number) < 0, alias[1] !== alias[1], alias[2] === -Infinity);
  const row: Row = {
    get first(): number { delete row.second; return 7; },
    second: 1,
  };
  console.log(JSON.stringify(Object.entries(row)));
  row.second = undefined;
  console.log("second" in row);
  console.log(JSON.stringify(Object.entries(row)));
}
`,
  toInt32: `${program.slice(0, observations)}export function run() {\n${program.slice(observations)}\n}\n`,
  ties: `
function walk(n: number): void {
  let a = 9007199254740991;
  let b = -9007199254740991;
  for (let i = 0; i < n; i++) {
    console.log(a | 0, b | 0);
    a = 1 + a;
    b = b - 1;
  }
}
export function run() { walk(4); }
`,
};
const release = caseBinary(programs, { args: ["--release", "--jobs", "4"] });
const dev = caseBinary(programs, { args: ["--dev", "--jobs", "4"] });

function compare(name, count, canonical) {
  const lines = binary => binary.run(name).trimEnd().split("\n");
  const expected = canonical ?? release.node(name).trimEnd().split("\n");
  assert.equal(expected.length, count);
  assert.deepEqual(lines(release), expected);
  assert.deepEqual(lines(dev), expected);
}

test("56 signed-zero, NaN, array and integer observations match Node", () => compare("probe", 56));
test("arithmetic quiets a signaling NaN before a Float64Array store", () => compare("signaling", 3, Array(3).fill(`${0x7ff80000} 0`)));
test("array aliases and reentrant own-entry reads match Node", () => compare("entries", 4));
test("binary64 words through both ToInt32 edges agree with Node in release and dev", () => compare("toInt32", words.length));
test("unit steps stop at both binary64 ties even when their low words are consumed", () => compare("ties", 4));
