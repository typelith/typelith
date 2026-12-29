// @deviation: #6 — Unbounded recursion through function values (closures kept in an array and called indirectly) traps
// ("call stack exhausted"); An indirect call is not an edge of the direct call graph, so it checks the stack itself
const table: ((n: number) => number)[] = [];
function make(k: number): (n: number) => number {
  return (n: number): number => (n === 0 ? k : 1 + (table[(n + k) % table.length] as (n: number) => number)(n - 1));
}
for (let k = 0; k < 3; k++) table.push(make(k));
console.log("shallow", (table[0] as (n: number) => number)(10));
console.log("before");
try {
  console.log((table[1] as (n: number) => number)(100000000));
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
}
// JS: after
console.log("after");
