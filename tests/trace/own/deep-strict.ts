import { isDeepStrictEqual as eq } from "lith:cli";
import { deepStrictEqual } from "lith:test";
function pair(a: unknown, b: unknown): void {
  let accepted = false;
  try { deepStrictEqual(a, b); accepted = true; } catch {}
  console.log(eq(a, b), eq(b, a), accepted);
}
pair(new Date(1), new Date(1)); pair(new Date(1), new Date(2)); pair(new Date(NaN), new Date(NaN));
pair(/a/g, /a/g); pair(/a/g, /a/i); pair(/a/g, /b/g);
const re = /a/g; re.lastIndex = 2; pair(re, /a/g);
pair(new Error("a"), new Error("a")); pair(new Error("a"), new Error("b"));
pair(new Error("a"), new TypeError("a"));
pair(new Error("a", { cause: { x: 1 } }), new Error("a", { cause: { x: 2 } }));
const a = new Uint8Array([1, 2, 3]), b = new Uint8Array([4, 2, 3]);
pair(a.buffer, a.slice().buffer); pair(a.buffer, b.buffer); pair(a, b); pair(a, a.slice());
pair(a, new Int8Array([1, 2, 3])); pair(new Float64Array([-0]), new Float64Array([0]));
pair(new DataView(a.buffer, 1), new DataView(b.buffer, 1));
pair(new DataView(a.buffer), new DataView(b.buffer)); pair(a.subarray(1), b.slice(1));
const shared = new SharedArrayBuffer(2), other = new SharedArrayBuffer(2);
pair(shared, other); new Uint8Array(shared)[1] = 1; pair(shared, other);
