// Higher-order functions: compose, curry, apply-n-times.
function compose<A, B, C>(f: (b: B) => C, g: (a: A) => B): (a: A) => C {
  return (a) => f(g(a));
}
const inc = (x: number): number => x + 1;
const dbl = (x: number): number => x * 2;
console.log(compose(inc, dbl)(5), compose(dbl, inc)(5));
function twice(f: (x: number) => number): (x: number) => number {
  return (x) => f(f(x));
}
console.log(twice(dbl)(3), twice(twice(inc))(0));
function nTimes(n: number, f: (x: number) => number, x: number): number {
  let r = x;
  for (let i = 0; i < n; i++) r = f(r);
  return r;
}
console.log(nTimes(10, dbl, 1), nTimes(0, inc, 42));
const curry = (a: number) => (b: number) => (c: number) => a * 100 + b * 10 + c;
console.log(curry(1)(2)(3));
const pipeline: ((x: number) => number)[] = [inc, dbl, inc, (x) => x * x];
console.log(pipeline.reduce((acc, f) => f(acc), 1));
