// A recursive local function capturing itself: a function declaration in a block has its value at block start; self recursion, recursion through an inner closure,
// capture together with outer locals, recursion after being passed as a value, and a new closure on each entry of the outer function.
function outer(base: number): number[] {
  function fact(n: number): number {
    return n <= 1 ? base : n * fact(n - 1);
  }
  function walk(n: number): number {
    const step = (k: number): number => (k <= 0 ? 0 : k + walk(k - 1));
    return step(n);
  }
  function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }
  function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }
  const r = [fact(5), walk(4), even(10) ? 1 : 0, odd(7) ? 1 : 0];
  return r;
}
console.log(outer(1).join(" "), outer(2).join(" "));

function makeCountdown(label: string): () => string {
  function down(n: number): string {
    return n === 0 ? label : `${n} ${down(n - 1)}`;
  }
  return () => down(3);
}
const a = makeCountdown("go");
const b = makeCountdown("lift-off");
console.log(a(), "|", b());

// in a top-level block
{
  function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
  const fs = [fib];
  console.log(fs[0]!(15), fs[0] === fib);
}

// a new closure each iteration, each recursing on its own
const counters: (() => number)[] = [];
for (let i = 1; i <= 3; i++) {
  function sum(n: number): number { return n === 0 ? 0 : i + sum(n - 1); }
  counters.push(() => sum(4));
}
console.log(counters.map((f) => f()).join(","));
