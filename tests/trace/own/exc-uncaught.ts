// A program whose last action is an uncaught throw; output before it must be kept.
console.log("start");
function fail(n: number): number {
  if (n > 2) throw new Error(`fail at ${n}`);
  return n;
}
let s = 0;
for (let i = 0; i < 5; i++) {
  s += fail(i);
  console.log("ok", i, s);
}
console.log("unreachable");
