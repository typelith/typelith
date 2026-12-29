// `a % b` on f64 operands takes an i64 remainder when both are integers below 2^62 in magnitude and b !== 0,
// otherwise fmod. Covers the edges of that test: signs, zero divisor, ±0 dividend, 2^62 and 2^63, 2^53 + 2,
// non-integers, NaN / ±Infinity, the smallest subnormal, and the int-range values the loops of fasta / delaunator use.
const xs: number[] = [7, -7, 7.5, -7.5, 0, -0, 1, -1, 3, -3, 1e20, -1e20, 2 ** 62, -(2 ** 62), 2 ** 62 - 1024, 2 ** 63, -(2 ** 63),
  2 ** 53 + 2, 2 ** 53 - 1, NaN, Infinity, -Infinity, 4611686018427387903, 0.1, 5e-324, 2147483647, -2147483648, 4294967296, 1e15 + 7];
let out = "";
for (const a of xs) {
  let line = "";
  for (const b of xs) line += String(a % b) + " ";
  out += line + "\n";
}
console.log(out);

// values whose type is number but which are integers at run time (the facts cannot tell)
function lcg(seed: number, n: number): number {
  let s = seed;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 3877 + 29573) % 139968;
    acc = (acc * 31 + s) % 1000003;
  }
  return acc;
}
console.log(lcg(42, 100000), lcg(-42, 1000), lcg(0.5, 1000));

function park(n: number): number {
  let seed = 20261031;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    seed = (seed * 16807) % 2147483647; // the product exceeds 2^31 but stays below 2^62
    sum += seed % 1000;
  }
  return sum;
}
console.log(park(100000));

const hashSize = 37;
let h = 0;
for (let k = -50; k < 50; k++) h += ((k + 3) % hashSize) * 7 + (k % 3) - (-k % 4);
console.log(h);
