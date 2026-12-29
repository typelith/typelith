// BigInt in control flow and language features: generic classes, static fields, async functions and generators
// (values live in coroutine frames across await / yield), switch, default parameters, destructuring, try/finally.
class Box<T> {
  constructor(public v: T) {}
  get(): T { return this.v; }
}
class Counter {
  static total = 0n;
  static add(v: bigint): void { Counter.total += v; }
}
async function slowSum(n: bigint): Promise<bigint> {
  let s = 0n;
  for (let i = 1n; i <= n; i++) {
    s += i * 18446744073709551615n;
    if (i % 3n === 0n) await Promise.resolve();
  }
  return s;
}
function* gen(limit: bigint): Generator<bigint> {
  let a = 0n, b = 1n;
  while (a < limit) {
    yield a;
    [a, b] = [b, a + b];
  }
}
function classify(x: bigint): string {
  switch (x) {
    case 0n: return "zero";
    case 1n: return "one";
    case 18446744073709551616n: return "two64";
    default: return "other";
  }
}
function withDefault(x: bigint = 42n, { y = 7n }: { y?: bigint } = {}): bigint {
  return x + y;
}
async function main(): Promise<void> {
  const b = new Box<bigint>(5n);
  b.v *= 10n;
  console.log(b.get(), new Box(2n ** 80n).get());
  Counter.add(3n);
  Counter.add(2n ** 65n);
  console.log(Counter.total);
  console.log(await slowSum(10n));
  const fib: bigint[] = [];
  for (const f of gen(10n ** 30n)) fib.push(f);
  console.log(fib.length, fib[fib.length - 1]);
  console.log(classify(0n), classify(1n), classify(2n ** 64n), classify(5n));
  console.log(withDefault(), withDefault(1n), withDefault(1n, { y: 2n ** 70n }));
  let r = 0n;
  try {
    r = 10n;
    throw new Error("x");
  } catch {
    r += 1n;
  } finally {
    r *= 2n;
  }
  console.log(r);
  const [p, q = 9n] = [1n];
  const { m, n: nn } = { m: 3n, n: 2n ** 64n };
  console.log(p, q, m, nn);
  const opt: { v?: bigint } = {};
  console.log(opt.v ?? -1n, opt.v === undefined);
  const xs = [5n, 3n, 2n ** 64n, -1n];
  console.log(xs.filter((x) => x > 2n), xs.some((x) => x === 2n ** 64n), xs.find((x) => x < 0n));
  console.log(typeof b.v, typeof Counter.total);
}
void main();
