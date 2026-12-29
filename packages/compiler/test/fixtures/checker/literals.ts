// Regular expression and bigint literals; a self-referencing named function expression.
const re = /a(b+)c/gi;
const m = "xABBc".match(/a(b+)c/i);
console.log(re.flags, m !== null && m[1]);
const big: bigint = 12345678901234567890123n;
const small: bigint = 42n;
console.log(big + small, small * 2n);
const fact = function f(n: number): number {
  return n <= 1 ? 1 : n * f(n - 1);
};
console.log(fact(5));
