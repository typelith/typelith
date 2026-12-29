// @deviation: R5 — `using` in a C-style for head is a constant declaration (no per-iteration copies): disposed once when the loop ends; Node 26 disposes every per-iteration copy.
const log: string[] = [];
function res(name: string): Disposable {
  return { [Symbol.dispose](): void { log.push("dispose " + name); } };
}
for (using r = res("cfor"), i = { n: 0, [Symbol.dispose](): void { log.push("counter"); } }; i.n < 2; i.n++) {
  log.push("cfor " + i.n);
}
console.log(log.join(", "));
log.length = 0;
// break and return leave the loop through the same single disposal
function find(k: number): number {
  for (using r = res("find"), i = { n: 0, [Symbol.dispose](): void { log.push("counter"); } }; i.n < 10; i.n++) {
    if (i.n === k) return i.n;
    if (i.n > 5) break;
  }
  return -1;
}
log.push("found " + find(2));
log.push("found " + find(20));
console.log(log.join(", "));
