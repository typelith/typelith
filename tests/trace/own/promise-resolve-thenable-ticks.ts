// Resolving with a promise (or returning one from a then callback) costs two extra ticks.
let tick = 0;
const ticks: string[] = [];
function counter(n: number): void {
  if (n === 0) return;
  Promise.resolve().then(() => {
    tick++;
    counter(n - 1);
  });
}
counter(8);
const inner = Promise.resolve("x");
new Promise((resolve) => resolve(inner)).then(() => ticks.push(`resolve(promise) at ${tick}`));
Promise.resolve(1)
  .then(() => inner)
  .then(() => ticks.push(`then returns promise at ${tick}`));
Promise.resolve(1)
  .then(() => "plain")
  .then(() => ticks.push(`then returns value at ${tick}`));
Promise.resolve(inner).then(() => ticks.push(`Promise.resolve(promise) at ${tick}`));
console.log(Promise.resolve(inner) === inner);
setTimeout(() => {
  for (const t of ticks) console.log(t);
}, 0);
