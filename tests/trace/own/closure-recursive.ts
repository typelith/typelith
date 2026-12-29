// Recursive local functions and closures referring to themselves.
function outer(n: number): number {
  function fact(k: number): number {
    return k <= 1 ? 1 : k * fact(k - 1);
  }
  return fact(n);
}
console.log(outer(5), outer(10));
const fib = (n: number): number => (n < 2 ? n : fib(n - 1) + fib(n - 2));
console.log(fib(15));
function walk(depth: number): string {
  const parts: string[] = [];
  const go = (d: number): void => {
    parts.push(String(d));
    if (d < depth) go(d + 1);
  };
  go(0);
  return parts.join(">");
}
console.log(walk(4));
let fwd: (n: number) => number = (n) => n;
const user = (n: number): number => fwd(n) + 1;
fwd = (n) => n * 100;
console.log(user(2));
