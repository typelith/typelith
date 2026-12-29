// Soundness probe s13_numconv. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const strs = ["0x", "0x1F", "-0x10", " 12 ", "1e", "1.e5", ".5", "5.", "+.5", "-0", "1e-400", "1e400", "Infinity", "-Infinity", "+Infinity",
  "123456789012345678901234567890", "0.000000000000000000000001", "9007199254740993", "4.9e-324", "2.4703282292062328e-324",
  "1.7976931348623158e308", "0b102", "0o17", "1_000", "١٢", " 12 ", "00012", "-", "e5", "1e+", "0.1e-"];
for (const s of strs) console.log(JSON.stringify(s), Number(s), parseFloat(s), parseInt(s), parseInt(s, 16));
const nums = [0.1, 1 / 3, 1e21, 1e-7, 123e-20, 5e-324, 1.7976931348623157e308, -0, 2 ** 53 + 2, 0.000001, 1234.5678];
for (const n of nums) console.log(String(n), n.toString(2), n.toString(36), n.toString(7), n.toFixed(3), n.toExponential(4), n.toPrecision(6));
console.log((JSON.parse("[-0, 1E2, 0.5e-3, 123456789012345678, 1.0000000000000002, -1e400]") as number[]).map((x: number) => String(x)).join(","));
console.log(parseInt("  -0"), Object.is(parseInt("-0"), -0), parseInt("123", 2.9), parseInt("z", 36), parseInt("0x", 16), parseInt("10", 37));
console.log((255).toString(16.5), (-255.5).toString(2));
