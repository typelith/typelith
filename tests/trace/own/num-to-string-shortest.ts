// Number::toString over many doubles (Ryu in the native runtime, runtime-c/lith_ryu.c): boundaries, powers of two and ten, subnormals, the layouts of the spec, and pseudo-random bit patterns.
let seed = 123456789;
function rnd(): number {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}

let hash = 0;
let count = 0;
function feed(x: number): void {
  const s = String(x);
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
  count++;
}

const fixed = [
  5e-324, 1e-323, 2.2250738585072009e-308, 2.2250738585072014e-308, 1.7976931348623157e308, 9007199254740991, 9007199254740992, 9007199254740993,
  18014398509481984, 1e21, 1e-7, 1.5e-7, 123456789012345680000, 1.2345678901234568e21, 0.000001, 0.0000015, 1e20, 999999999999999900000, 0.1, 0.2, 0.3,
  0.1 + 0.2, 1 / 3, 2 / 3, 100.5, -100.5, 1.7976931348623157e308 / 2, 4.35, 2.675, 1.005, 8.41e21, 2e-323, 1.1125369292536007e-308, 4.4501477170144028e-308,
  5e-324 * 3, 2.2250738585072014e-308 * 2, 0.000001234, 0.0000001234, 1234.5678, 4294967296.5, -4294967296.5, 3.141592653589793, 2.718281828459045,
];
console.log(fixed.map((x) => String(x)).join(" "));
console.log(fixed.map((x) => String(-x)).join(" "));

// powers of two and their neighbourhood (the closer lower boundary)
let p = 1;
for (let e = 0; e < 1024; e++) {
  feed(p);
  feed(p * 1.0000000000000002);
  if (e < 1023) p *= 2;
}
p = 1;
for (let e = 0; e < 1074; e++) {
  p /= 2;
  feed(p);
  feed(p * 1.0000000000000002);
}
console.log(count, hash);
// powers of ten
for (let e = -323; e <= 308; e++) {
  feed(Number("1e" + e));
  feed(Number("3e" + e));
  feed(Number("9.999999999999999e" + (e > 300 ? 300 : e)));
}
console.log(count, hash);
// subnormals
for (let i = 1; i < 3000; i++) feed(5e-324 * i * i);
console.log(count, hash);
// the whole exponent range
for (let i = 0; i < 60000; i++) {
  const e = Math.floor(rnd() * 2098) - 1074;
  const m = 1 + rnd() + rnd() * 2.220446049250313e-16 * 1024;
  let x = m;
  let k = e;
  while (k > 500) { x *= 3.273390607896142e150; k -= 500; }
  while (k < -500) { x *= 3.054936363499605e-151; k += 500; }
  x *= Math.pow(2, k);
  feed(i % 2 === 0 ? x : -x);
  if (i % 7500 === 0) console.log(String(x));
}
console.log(count, hash);
// few digits, the usual case
for (let i = 0; i < 40000; i++) {
  const d = Math.floor(rnd() * 1000000);
  feed(d / 100);
  feed(d / 1000000);
  feed(rnd());
  feed(d * 1e15 + 0.5);
}
console.log(count, hash);
console.log(JSON.stringify([0.1, 1e21, 1e-7, -1.5, 123.456]), `${1.5}`, "" + 2.5, (0.000001).toString(), (1e21).toString());
