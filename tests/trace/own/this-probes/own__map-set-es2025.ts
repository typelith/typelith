// The dynamic-`this` probes split out of map-set-es2025.ts (a this-typed callback with a thisArg);
const m = new Map<string, number>([
  ["a", 1],
  ["b", 2],
]);
const acc = { s: "" };
m.forEach(function (this: { s: string }, v: number, k: string, mm: Map<string, number>) {
  this.s += k + v + mm.size + ";";
}, acc);
console.log(acc.s);
export {};
