// bigint literals and operators in the backend (STRLEAK-3): arithmetic, bitwise, shifts,
// unary, relational comparisons between bigints and against numbers (exact, NaN unordered), and the RangeErrors.
const MIN_I64: bigint = -(1n << 63n);
const MAX_I64: bigint = (1n << 63n) - 1n;
const BIG: bigint = 123456789012345678901234567890n;

function show(label: string, v: bigint): void {
  console.log(`${label} ${v}`);
}

// hir/tree/ops.ts splitI64BigInt: the self-host leaf that hit the missing `<`
function split(value: bigint): string {
  if (value < MIN_I64 || value > MAX_I64) return "out of range";
  const u64: bigint = BigInt.asUintN(64, value);
  const lo = Number(u64 & 0xffffffffn) | 0;
  const hi = Number((u64 >> 32n) & 0xffffffffn) | 0;
  return `lo=${lo} hi=${hi}`;
}

function attempt(label: string, f: () => bigint): void {
  try {
    console.log(`${label} ${f()}`);
  } catch (e) {
    console.log(`${label} threw ${e instanceof RangeError} ${(e as Error).message}`);
  }
}

const a: bigint = 7n;
const b: bigint = 0n - 3n; // `-3n` would have the literal type -3n (TSS8001 bigint-literal)
show("add", a + b);
show("sub", a - b);
show("mul", a * b);
show("div", a / b);
show("rem", a % b);
show("pow", a ** 20n);
show("and", a & b);
show("or", a | b);
show("xor", a ^ b);
show("shl", a << 70n);
show("sar", BIG >> 40n);
show("sar-neg", b >> 1n);
show("neg", -BIG);
show("not", ~a);
show("big*big", BIG * BIG);
show("min-1", MIN_I64 - 1n);
show("max+1", MAX_I64 + 1n);
let acc: bigint = 1n;
for (let i = 0; i < 30; i++) acc = acc * 10n + 7n;
show("acc", acc);
acc -= 7n;
show("acc-=", acc);

console.log(a < b, a <= b, a > b, a >= b, b < a, a <= a, a >= a);
console.log(BIG > MAX_I64, -BIG < MIN_I64, MIN_I64 < MAX_I64, BIG >= BIG, BIG < BIG);
console.log(a < 7.5, a > 6.5, a <= 7, a >= 7, a < 7, b > -3.5, b < -2.9);
console.log(7.5 > a, 6.5 < a, 7 >= a, -4 < b, 1e40 > BIG, -1e40 < BIG, 1e29 < BIG);
console.log(a < NaN, a <= NaN, a > NaN, a >= NaN, NaN < a, NaN >= a);
console.log(a < Infinity, a > -Infinity, BIG < Infinity, -BIG > -Infinity, Infinity <= a);

console.log(split(0n), split(0n - 1n), split(MIN_I64), split(MAX_I64), split(MAX_I64 + 1n), split(MIN_I64 - 1n), split(4294967296n));

const zero: bigint = 0n;
attempt("div0", () => a / zero);
attempt("rem0", () => a % zero);
attempt("negexp", () => a ** b);
attempt("ok", () => BIG / a);
