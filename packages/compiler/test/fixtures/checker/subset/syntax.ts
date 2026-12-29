// Syntax-level subset rules (syntax.ts). Each `// @expect CODE…` names the diagnostics of the next line.
// @expect TSS1002
var a = 1;
const o: Record<string, number> = { a };
for (const k in o) console.log(k); // for..in is in the subset again
console.log(a == 1);
declare const u: number | string;
// @expect TSS1007
console.log(u == 1);
console.log(a === 1, o == null);
// @expect TSS1016
console.log(typeof globalThis);
const name = "./x.js";
export async function load(): Promise<void> {
  // @expect TSS1026
  await import(name);
}

// @expect TSS1069
const __rt_privateHook = 1;
// @expect TSS1069
export { __rt_privateHook as __lib_Math$abs };

// A `let` of a destructuring is no more exportable through a list than any other `let`.
let { unpackedA, y: [unpackedB] } = { unpackedA: 1, y: [2] };
// @expect TSS1043
export { unpackedA, unpackedB as renamedB };
export function bumpUnpacked(): void { unpackedA++; unpackedB++; }

interface UserShape {
  // @expect TSS1069
  __lib_reservedMember(): number;
}

// @expect TSS1084
console.log(import.meta.url);
import { Worker } from "lith:worker";
// @expect TSS1087
new Worker(1);
