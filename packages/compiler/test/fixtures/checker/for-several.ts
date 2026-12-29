// A `for` initializer with several declarations, with closures over the per-iteration copies
// and a `using` pair disposed in reverse order after the loop.
let total = 0;
for (let i = 0, j = 10; i < j; i++, j--) total += i * j;
console.log(total);
const fns: (() => number)[] = [];
for (let i = 0, k = 100; i < 3; i++) fns.push(() => i + k);
console.log(fns.map((f) => f()).join(","));
const log: string[] = [];
function res(name: string): Disposable {
  return { [Symbol.dispose](): void { log.push("dispose " + name); } };
}
for (using a = res("a"), b = res("b"); log.length < 1; ) log.push("body");
console.log(log.join(";"));
