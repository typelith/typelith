// BigInt: literals, arithmetic, comparisons, conversions, errors, collections.
function show(label: string, v: bigint): void {
  console.log(label, v, v.toString(), typeof v);
}

function main(): void {
  const two63: bigint = 9223372036854775808n;
  const two64: bigint = 18446744073709551616n;
  const zero: bigint = 0n;
  const one: bigint = 1n;
  show("2^63", two63);
  show("-2^63", -two63);
  show("2^63-1", two63 - 1n);
  show("2^64", two64);
  show("2^64-1", two64 - 1n);
  show("-2^64", -two64);
  show("-2^64-1", -two64 - 1n);
  show("2^64+1", two64 + 1n);
  // overflow promotion and back
  let x = 18446744073709551615n;
  x = x + 1n;
  show("u64max+1", x);
  x = x - 1n;
  show("back", x);
  let p = 1n;
  for (let i = 0; i < 100; i++) p = p * 3n;
  show("3^100", p);
  for (let i = 0; i < 100; i++) p = p / 3n;
  show("3^100/3^100", p);
  // division and remainder signs
  const ds: bigint[] = [7n, -7n];
  const ns: bigint[] = [3n, -3n];
  for (const a of ds) for (const b of ns) console.log(a, "/", b, "=", a / b, a, "%", b, "=", a % b);
  console.log(-two63 / -1n, -two63 % -1n);
  console.log((two64 * 5n + 3n) / 7n, (two64 * -5n - 3n) % 7n);
  // comparisons
  console.log(1n < 2n, 2n <= 2n, two64 > two63, -two64 >= two64, 1n === 1n, two64 === 18446744073709551616n, two64 !== two63);
  console.log(1n < 1.5, 2n > 1.5, -1n < -0.5, two64 > 1e19, two64 < 1e20, 3n >= 3, 0n < NaN, 0n >= NaN);
  // radix
  console.log((255n).toString(16), (-255n).toString(2), two64.toString(36), (0n).toString(7));
  // BigInt()
  console.log(BigInt(42), BigInt("0x1f"), BigInt("  -123  "), BigInt(true), BigInt(""), BigInt(1e21), BigInt(-9007199254740993));
  // pow
  console.log(2n ** 100n, (-2n) ** 63n, 0n ** 0n);
  // unary, inc/dec
  let c = 5n;
  c++;
  c += 10n;
  const old = c--;
  console.log(c, old, -c, ~c);
  // truthiness
  console.log(zero ? "t" : "f", one ? "t" : "f", two64 ? "t" : "f", !zero);
  // template and concat
  console.log(`${two64}!`, "v=" + 12n, String(-5n));
  // typeof on unknown
  const u: unknown = 7n;
  console.log(typeof u, u);
  // Number()
  console.log(Number(two64), Number(-7n), Number(2n ** 1100n));
  // errors
  try { console.log(1n / 0n); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log(1n % 0n); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log(2n ** -1n); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log(BigInt(1.5)); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log(BigInt("1x")); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log(JSON.stringify({ a: 1n })); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  try { console.log((1n).toString(1)); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  // collections
  const s = new Set<bigint>([1n, 1n, two64, 18446744073709551616n, 2n]);
  console.log(s.size, s.has(two64), [3n, two64, -1n]);
  const m = new Map<bigint, string>();
  m.set(two64, "big");
  m.set(5n, "five");
  console.log(m.get(18446744073709551616n), m.get(5n), m.get(6n));
  console.log({ v: 10n, w: -two64 });
  console.log(BigInt.asIntN(64, two63), BigInt.asUintN(64, -1n), BigInt.asIntN(8, 255n), BigInt.asUintN(100, -1n));
}
main();
