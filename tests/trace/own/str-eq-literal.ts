// `x === "lit"` / `!==` / switch cases against short ASCII literals are compared inline (type id, length, bytes).
// Operands: string, string | null, unknown (numbers, booleans, objects, arrays, undefined), UTF-16 strings of the same
// length, strings built at run time (concat, slice, fromCharCode, repeat, join), the empty literal, lengths 1–17.
const lits = ["", "a", "ab", "abc", "abcd", "abcde", "abcdefg", "abcdefgh", "abcdefghi", "abcdefghijklmnop", "abcdefghijklmnopq"];

function eqA(x: string): number {
  let n = 0;
  if (x === "") n |= 1;
  if (x === "a") n |= 2;
  if (x === "ab") n |= 4;
  if (x === "abc") n |= 8;
  if (x === "abcd") n |= 16;
  if (x === "abcde") n |= 32;
  if (x === "abcdefg") n |= 64;
  if (x === "abcdefgh") n |= 128;
  if (x === "abcdefghi") n |= 256;
  if (x === "abcdefghijklmnop") n |= 512;
  if (x === "abcdefghijklmnopq") n |= 1024;
  if ("é" === x) n |= 2048;
  if (x !== "a") n |= 4096;
  return n;
}

function eqN(x: string | null): number {
  let n = 0;
  if (x === "") n |= 1;
  if (x === "a") n |= 2;
  if ("abcd" === x) n |= 4;
  if (x !== "abcdefgh") n |= 8;
  if (x === "abcdefghijklmnop") n |= 16;
  return n;
}

function eqU(x: unknown): number {
  let n = 0;
  if (x === "") n |= 1;
  if (x === "1") n |= 2;
  if (x === "true") n |= 4;
  if ("abc" === x) n |= 8;
  if (x !== "undefined") n |= 16;
  if (x === "[object Object]") n |= 32;
  return n;
}

function sw(x: string | null): number {
  switch (x) {
    case "n": return 1;
    case "\"": return 2;
    case "{": return 3;
    case "-": case "0": case "1": return 4;
    case "true": return 5;
    case "": return 6;
    case "null": return 7;
    default: return 0;
  }
}

const built: string[] = [];
for (const l of lits) {
  built.push(l);
  built.push(l.slice(0, l.length));
  built.push(("x" + l).slice(1));
  built.push(l + "");
  built.push(l.split("").join(""));
  built.push(l.length > 0 ? l.slice(0, l.length - 1) + "Z" : "Z");
  built.push(l.length > 0 ? "é" + l.slice(1) : "é");
  built.push(l.length > 0 ? "中" + l.slice(1) : "中");
}
built.push(String.fromCharCode(97));
built.push("ab".repeat(2).slice(0, 4));
built.push(["a", "b", "c", "d"].join(""));

let out = "";
for (const s of built) out += eqA(s) + "," + eqN(s) + "," + eqU(s) + "," + sw(s) + ";";
console.log(out);

const others: unknown[] = [null, undefined, 1, 0, true, false, {}, [], [1], "1", "true", "abc", "undefined", 1.5, NaN, "", "ééé"];
let o2 = "";
for (const v of others) o2 += eqU(v) + ";";
console.log(o2);
const nulls: (string | null)[] = [null, "n", "\"", "{", "-", "0", "1", "true", "", "null", "nul", "nulll", "x", "é"];
let o3 = "";
for (const v of nulls) o3 += eqN(v) + "/" + sw(v) + ";";
console.log(o3);

// characters read from a text one at a time (the awfy/json shape)
const text = "{\"k\": [1, -2, true, null], \"s\": \"a\\\"b\"}\n";
let counts = [0, 0, 0, 0, 0, 0, 0, 0];
for (let i = 0; i < text.length; i++) {
  const c: string | null = text.substring(i, i + 1);
  counts[sw(c)]!++;
  if (" " === c || "\n" === c) counts[0]!++;
}
console.log(counts.join(" "));
