// Immediately invoked function expressions and function expressions as values.
const v = ((a: number, b: number): number => a + b)(2, 3);
console.log(v);
const counter = (() => {
  let c = 0;
  return () => ++c;
})();
counter();
console.log(counter());
const table = (function (): number[] {
  const t: number[] = [];
  for (let i = 0; i < 5; i++) t.push(i * i);
  return t;
})();
console.log(table.join(","));
const named = function fact(n: number): number {
  return n <= 1 ? 1 : n * fact(n - 1);
};
console.log(named(6));
