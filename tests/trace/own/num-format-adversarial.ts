// Decimal boundaries, signed zero, exceptional values and exact rounding versus Node.
const values: number[] = [
  -0, 0, NaN, Infinity, -Infinity, 5e-324, -5e-324, 1e-323,
  2.225073858507201e-308, 2.2250738585072014e-308, 1.7976931348623157e308,
  1e21, 999999999999999900000, 1.0000000000000001e21,
  1e-7, 9.999999999999998e-8, 1.0000000000000001e-7, 1e-6,
  9007199254740990, 9007199254740991, 9007199254740992, 9007199254740994,
  0.1 + 0.2, -2147483649, -2147483648.0000005, -2147483648,
  -2147483647.9999998, 2147483646, 2147483647, 2147483647.0000002,
  2147483647.9999998, 2147483648, 2147483649,
  1.005, 2.675, 0.615, 1.25, -1.25, 2.55, 1000000000000000100
];
for (const x of values) {
  console.log(String(x), x.toString(), `(${x})`, "v=" + x, JSON.stringify([x]));
  console.log(x.toFixed(0), x.toFixed(2), x.toFixed(20), x.toString(16));
}
function build(prefix: string): string {
  let s = prefix;
  for (let i = 0; i < values.length; i++) {
    s += values[i]!;
    s += "|";
    if (i === 20) s += "中";
    s += `[${values[i]!}]`;
  }
  return s;
}
console.log(build(""), build("宽"));
let count = 0;
function next(): number { count++; return count === 3 ? -0 : count / 3; }
function effects(): string {
  let s = "";
  for (let i = 0; i < 5; i++) s += next() + ":" + next() + ";";
  return s;
}
console.log(effects(), count);
