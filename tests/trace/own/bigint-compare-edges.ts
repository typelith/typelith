// bigint semantics at the edges: exact comparison against numbers (NaN unordered, -0, the
// 2^53 boundary, fractions, infinities, values beyond the double range), shifts by negative and huge counts, exponent
// corner cases, truncating division, and equality by value (===, includes, Map / Set keys, switch).
function id(x: bigint): bigint { return x; }
const z: bigint = 0n;
const two: bigint = 2n;
function cmp(a: bigint, x: number): string {
  return [a < x, a <= x, a > x, a >= x, x < a, x <= a, x > a, x >= a].map((v) => (v ? "1" : "0")).join("");
}
console.log("nan", cmp(1n, NaN));
console.log("-0", cmp(0n, -0), cmp(0n, 0));
console.log("2^53", cmp(9007199254740993n, 9007199254740992), cmp(9007199254740993n, 9007199254740994), cmp(two ** 53n, 9007199254740992));
console.log("frac", cmp(1n, 1.5), cmp(1n, 0.5), cmp(z - 1n, -0.5), cmp(0n, 5e-324), cmp(0n, -5e-324));
console.log("inf", cmp(z - 1n, -Infinity), cmp(1n, Infinity), cmp(two ** 1024n, Infinity), cmp(z - two ** 1024n, -Infinity));
console.log("huge", cmp(two ** 1024n, 1.7976931348623157e308), cmp(z - two ** 1024n, -1.7976931348623157e308));

console.log("div", String(id(z - 7n) / id(2n)), String(id(z - 7n) % id(2n)), String(id(7n) % id(z - 2n)), String(id(7n) / id(z - 2n)));
console.log("shift", String(id(1n) << id(z - 1n)), String(id(z - 5n) >> id(1n)), String(id(1n) >> id(z - 3n)), String(id(z - 1n) << id(z - 1n)));
const far: bigint = 100000000000000000000n;
console.log("far", String(id(1n) >> far), String(id(z - 1n) >> far), String(id(1n) << (z - far)), String(id(z - 3n) << (z - far)), String(id(0n) << far));
console.log("pow", String(id(0n) ** id(0n)), String(id(z - 2n) ** id(3n)), String(id(1n) ** far), String(id(z - 1n) ** (far + 1n)), String(id(0n) ** far));
console.log("unary", String(~id(0n)), String(~id(z - 1n)), String(-id(0n)), String(-(-id(5n))));
function attempt(label: string, f: () => bigint): void {
  try { console.log(label, String(f())); } catch (e) { console.log(label, e instanceof RangeError, (e as Error).message); }
}
attempt("0/0", () => id(0n) / id(0n));
attempt("1**-1", () => id(1n) ** id(z - 1n));
attempt("1<<far", () => id(1n) << far);
attempt("1>>-far", () => id(1n) >> (z - far));
attempt("2**far", () => id(2n) ** far);

const big: bigint = 1000000000000000000000n;
const p = id(10n) * big;
const q = id(10n) * big;
const up: unknown = p;
const uq: unknown = q;
console.log("eq", p === q, p !== q, up === uq, [p].includes(q), [p].indexOf(q), Object.is(p, q));
const m = new Map<bigint, string>([[p, "hit"]]);
console.log("keys", m.get(q), new Set<bigint>([p, q]).size);
switch (p) {
  case 10000000000000000000000n: console.log("switch hit"); break;
  default: console.log("switch miss");
}
let x: bigint = 5n;
x++; x += 10n; x *= 3n; x /= 2n; x %= 7n; x **= 3n; x <<= 2n; x >>= 1n; x &= 255n; x |= 256n; x ^= 1n; x--;
console.log("update", String(x), String(x++), String(--x), typeof x, id(0n) ? "t" : "f", !id(0n), `${x}` + x);
