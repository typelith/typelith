// Number::toString of non-integers is written straight into the runtime's byte buffers (str.numberAscii), and
// JSON.stringify builds no index key string for primitive array elements when there is no replacer. Covers every
// layout of the shortest form (plain, leading "0.000", exponent with and without fraction, negative), through
// String(x), template literals, concatenation, the string builder (`s += x` in a loop), toString, JSON.stringify of
// arrays (nested, with holes of undefined / functions, with a replacer, with toJSON), and the number-string cache.
const xs: number[] = [0.1, -0.1, 0.5703101826693444, 203.24, 3.5675855626201193e+24, -3.5675855626201193e+24, 5.410550956339832e-10,
  1e21, 1e-7, 1.5e-7, 0.000001, 0.0000015, 123456789012345680000, 1.7976931348623157e+308, 5e-324, -5e-324, 2 ** 53 + 2,
  2 ** 60, -(2 ** 60), 1 / 3, -2 / 3, 130.2941572993501, 1e-300, 123.456, -0.0001, 9007199254740993, 4.35, 0.30000000000000004];
let a = "";
for (const x of xs) a += String(x) + "|" + `${x}` + "|" + ("v=" + x) + "|" + x.toString() + "\n";
console.log(a);
let b = "";
for (let i = 0; i < 3; i++) for (const x of xs) b += x;
console.log(b.length, b.slice(0, 120));
console.log(JSON.stringify(xs));
console.log(JSON.stringify([xs.slice(0, 3), [1.5, [2.25, -3.125]], "s", true, null, undefined, () => 1, NaN, Infinity]));
console.log(JSON.stringify(xs.slice(0, 4), (k, v) => (typeof v === "number" ? v * 2 : v)));
console.log(JSON.stringify(xs.slice(0, 4), (k, v) => (k === "2" ? "two" : v)));
console.log(JSON.stringify([{ toJSON: (k: string) => "key " + k }, 0.25, { toJSON: (k: string) => k + k }]));
console.log(JSON.stringify([0.5, 1.5, [2.5, { x: 3.5 }]], null, 2));
const many: number[] = [];
for (let i = 0; i < 5000; i++) many.push(i / 7 + (i % 3) * 1e-12);
let chk = 0;
for (let r = 0; r < 3; r++) {
  const s = JSON.stringify(many);
  chk = (chk * 31 + s.length + s.charCodeAt(r * 1000)) | 0;
  for (let i = 0; i < many.length; i += 97) chk = (chk * 31 + String(many[i]).length) | 0;
}
console.log(chk);
