// (a): a first-order generic function value as a result (call-site instantiation).
function make(): <T>(x: T) => T {
  return (x) => x;
}
const id = make();
console.log(id(2) + 1, id("s").length, id(true));
function twice(): <R>(fn: () => R) => R[] {
  return (fn) => [fn(), fn()];
}
const pair = twice()(() => "x");
console.log(pair.join("+"), twice()(() => 3)[1]! * 2);
let calls = 0;
const counted = twice()(() => ++calls);
console.log(counted.join(","), calls);
