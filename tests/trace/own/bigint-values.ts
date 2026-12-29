// BigInt values in every storage position: locals, parameters, returns, class fields,
// object literals, arrays, closures, globals, unions with undefined / null / number, generics and unknown.
let counter = 0n;
const BIG = 2n ** 70n;

class Account {
  balance: bigint;
  readonly id: bigint;
  constructor(id: bigint, balance: bigint) {
    this.id = id;
    this.balance = balance;
  }
  deposit(v: bigint): bigint {
    this.balance += v;
    return this.balance;
  }
}

function maybe(x?: bigint): string {
  return x === undefined ? "none" : (x * 2n).toString();
}

function pick(x: bigint | number): string {
  return typeof x === "bigint" ? "bigint " + (x + 1n).toString() : "number " + String(x + 1);
}

function first<T>(xs: T[]): T {
  return xs[0]!;
}

function nullable(x: bigint | null): bigint {
  return x ?? -1n;
}

function main(): void {
  const acct = new Account(18446744073709551615n, 100n);
  acct.deposit(50n);
  acct.deposit(BIG);
  console.log(acct.id, acct.balance, acct);
  const obj = { a: 1n, b: BIG, c: "x" };
  obj.a += 41n;
  console.log(obj.a, obj.b, obj);
  const arr: bigint[] = [];
  for (let i = 0n; i < 5n; i++) arr.push(i * BIG);
  console.log(arr, arr.length, arr.indexOf(2n * BIG), arr.includes(3n * BIG), arr.map((v) => v / BIG));
  let sum = 0n;
  for (const v of arr) sum += v;
  console.log(sum, arr.reduce((p, v) => p + v, 0n) === sum);
  const adders: (() => bigint)[] = [];
  for (let k = 1n; k <= 3n; k++) adders.push(() => k * 1000000000000000000000n);
  console.log(adders.map((f) => f()));
  let captured = 5n;
  const bump = (): void => { captured *= 3n; };
  bump();
  bump();
  console.log(captured);
  for (let i = 0; i < 3; i++) counter += BIG;
  console.log(counter, counter > BIG);
  console.log(maybe(), maybe(21n), maybe(BIG));
  console.log(pick(1n), pick(1), pick(BIG));
  console.log(first([7n, 8n]), first<bigint>([BIG]));
  console.log(nullable(null), nullable(5n));
  const u: unknown = BIG;
  console.log(typeof u === "bigint" ? (u as bigint) + 1n : "no");
  const sorted = [3n, -1n, BIG, 0n, -BIG].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
  console.log(sorted);
  const m = new Map<string, bigint>([["a", 1n], ["b", BIG]]);
  let total = 0n;
  m.forEach((v) => { total += v; });
  console.log(total, [...m.values()]);
  const pairs: [bigint, string][] = [[1n, "one"], [BIG, "big"]];
  for (const [k, name] of pairs) console.log(name, k);
  console.log([1n, 2n, 3n].join("-"), String([BIG]), `${[1n, 2n]}`);
}
main();
