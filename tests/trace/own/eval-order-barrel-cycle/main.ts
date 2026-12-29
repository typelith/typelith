// A barrel cycle: b.ts value-imports later from a.ts and does `export { f } from "./c.js"`; later() of a.ts calls b.f() (through the re-export,
// t5 types it to the declaration in c.ts and appends a synthetic import c.ts#f to a.ts); the top level of c.ts reads x of a.ts.
// Node 26.12.1: main requests b, b requests a; the b that a requests is on the stack, so a is evaluated first; then c (a already evaluated when x is read), b, main.
// If the synthetic import entered the evaluation order, a's out edges would be [b, c]: c would be evaluated before a and reading x would throw ReferenceError.
import { run } from "./b.js";

console.log("main evaluated", run());
