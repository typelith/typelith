// the emitted sequence of ToInt32(f64) (toint32-i64): boundaries, saturation, fractions, large numbers mod 2^32. Output must be byte identical to Node.
const vals: number[] = [
  -(2 ** 63 - 2048), 2 ** 63 - 2048, -(2 ** 63 + 4096), 2 ** 63 + 4096,
  0, -0, 1, -1, NaN, Infinity, -Infinity,
  0.5, -0.5, 1.9999999, -1.9999999, 2.5, -2.5, 4294967295.5, -4294967295.5,
  2147483647, 2147483648, 2147483649, -2147483648, -2147483649, 2147483647.9, -2147483648.9,
  4294967295, 4294967296, 4294967297, -4294967295, -4294967296, -4294967297, 8589934591.5,
  9007199254740992, 9007199254740993, -9007199254740992, 9007199254740991,
  4611686018427387904, -4611686018427387904, 4611686018427387905,
  9223372036854774784, -9223372036854774784, 9223372036854775807, 9223372036854775808, -9223372036854775808,
  -9223372036854777856, 9223372036854777856, 18446744073709551616, -18446744073709551616, 18446744073709555712,
  1e19, -1e19, 1e20, -1e20, 123456789012345678901234567890, -123456789012345678901234567890,
  1.7976931348623157e308, -1.7976931348623157e308, 5e-324, -5e-324, 1e15 + 0.5, 1e18, -1e18,
];
function toI(v: number): number { return v | 0; }
function toU(v: number): number { return v >>> 0; }
function sh(v: number): number { return (v << 3) | 0; }
function nt(v: number): number { return ~v; }
function mixed(v: number, w: number): number { return (v & w) ^ (v >> 1); }
let sum = 0;
for (let i = 0; i < vals.length; i++) {
  const v = vals[i]!;
  console.log(String(v), toI(v), toU(v), sh(v), nt(v), mixed(v, 0x0ff0f0f0), v >> 31, v >>> 31);
  sum = (sum + toI(v)) | 0;
}
console.log(sum);
// a separate matter from the int32 judgment: both uses of one value coexist
for (let i = 0; i < vals.length; i++) {
  const v = vals[i]!;
  console.log(v === (v | 0), Math.trunc(v) === v, (v | 0) === v);
}
