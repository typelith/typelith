// The same deterministic corpus runs under Node and Typelith.
// Keep each record ASCII. Encode input strings as UTF-16 code units and
// compare numbers by their bits, including the sign of zero.
// To check native output as well as Node, build it with lith,
// capture stdout, then set LITH_LANE_E_ORACLE to the absolute file path for cargo test.
const view = new DataView(new ArrayBuffer(8));

function bits(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  view.setFloat64(0, value);
  return view.getUint32(0) + "," + view.getUint32(4);
}

function fromBits(high: number, low: number): number {
  view.setUint32(0, high);
  view.setUint32(4, low);
  return view.getFloat64(0);
}

let seed = 0x9e3779b9;
function nextWord(): number {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed >>> 0;
}

function decimal(value: number): void {
  console.log("decimal\t" + bits(value) + "\t" + value.toString());
}

function precision(value: number, digits: number): void {
  console.log(
    "precision\t" + bits(value) + "\t" + digits + "\t" + value.toFixed(digits)
    + "\t" + value.toPrecision(digits === 0 ? 1 : digits)
    + "\t" + value.toExponential(digits) + "\t" + value.toExponential(),
  );
}

function radix(value: number, base: number): void {
  console.log("radix\t" + bits(value) + "\t" + base + "\t" + value.toString(base));
}

function units(s: string): string {
  let encoded = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0) encoded += ",";
    encoded += s.charCodeAt(i);
  }
  return encoded;
}


// parseInt is not exact for radixes other than powers of 2 and 10: the spec allows approximation, and V8 accumulates `result = result * multiplier + part` by 32-bit blocks,
// which compilers fuse on arm64 (one rounding) and not on x86-64 (two roundings), so the host V8 as expected value would depend on the architecture.
// Typelith results must agree across architectures; the runtime fuses; the expected value must be host independent too, so the fused multiply-add (fma) is simulated exactly with BigInt, accumulating at V8's block boundaries.
// Other radixes agree fully with V8's parseInt, which is used directly.
function decompose(x: number): bigint[] {
  // x (finite, non-negative) = mantissa * 2^exponent
  view.setFloat64(0, x);
  const high = view.getUint32(0);
  const low = view.getUint32(4);
  const exponent = (high >>> 20) & 0x7ff;
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
  if (exponent === 0) return [mantissa, -1074n];
  mantissa |= 1n << 52n;
  return [mantissa, BigInt(exponent - 1075)];
}

function scaled(mantissa: number, power: number): number {
  let result = mantissa;
  while (power > 1000) { result *= 2 ** 1000; power -= 1000; }
  while (power < -1000) { result *= 2 ** -1000; power += 1000; }
  return result * 2 ** power;
}

// a * b + c rounded once (nearest, ties to even); arguments are finite non-negative numbers
function fma(a: number, b: number, c: number): number {
  const da = decompose(a);
  const db = decompose(b);
  const dc = decompose(c);
  const productExponent = (da[1] as bigint) + (db[1] as bigint);
  const base = productExponent < (dc[1] as bigint) ? productExponent : (dc[1] as bigint);
  const sum = (((da[0] as bigint) * (db[0] as bigint)) << (productExponent - base)) + ((dc[0] as bigint) << ((dc[1] as bigint) - base));
  if (sum === 0n) return 0;
  let width = 0;
  for (let probe = sum; probe > 0n; probe >>= 1n) width++;
  if (width <= 53) return scaled(Number(sum), Number(base));
  const drop = BigInt(width - 53);
  let kept = sum >> drop;
  const rest = sum - (kept << drop);
  const half = 1n << (drop - 1n);
  if (rest > half || (rest === half && (kept & 1n) === 1n)) kept += 1n;
  return scaled(Number(kept), Number(base + drop));
}

function digitValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 122) return code - 87;
  if (code >= 65 && code <= 90) return code - 55;
  return 99;
}

function parseIntPortable(s: string, base: number): number {
  if (base < 2 || base > 36 || base === 10 || (base & (base - 1)) === 0) return parseInt(s, base);
  const text = s.trim();
  let start = 0;
  let negative = false;
  if (text.length > 0 && (text.charCodeAt(0) === 43 || text.charCodeAt(0) === 45)) {
    negative = text.charCodeAt(0) === 45;
    start = 1;
  }
  let end = start;
  while (end < text.length && digitValue(text.charCodeAt(end)) < base) end++;
  if (end === start) return NaN;
  // Leading zeros do not enter blocks (using up the multiplier budget would move the block boundaries)
  while (start + 1 < end && text.charCodeAt(start) === 48) start++;
  let value = 0;
  let chunk = 0;
  let multiplier = 1;
  const maximum = Math.floor(4294967295 / 36);
  for (let i = start; i < end; i++) {
    if (multiplier * base > maximum) {
      value = fma(value, multiplier, chunk);
      chunk = 0;
      multiplier = 1;
    }
    chunk = chunk * base + digitValue(text.charCodeAt(i));
    multiplier *= base;
  }
  value = fma(value, multiplier, chunk);
  return negative ? -value : value;
}

function parse(s: string, base: number): void {
  console.log(
    "parse\t" + units(s) + "\t" + base + "\t" + bits(Number(s))
    + "\t" + bits(parseFloat(s)) + "\t" + bits(parseIntPortable(s, base)),
  );
}

const edge = [
  NaN, Infinity, -Infinity, 0, -0, 0.5, -0.5, 99.5, 999.5, -999.5, 1.25, -1.25, 2.675,
  0.1, 1 / 3, 4.35, 1.005, 9.999999, -9.999999, 0.000001, 1e-7, 1e20, 1e21, -1e21,
  5e-324, -5e-324, 1e-323, 2.225073858507201e-308, 2.2250738585072014e-308,
  9007199254740991, 9007199254740992, 9007199254740994, 1.7976931348623157e308,
  -1.7976931348623157e308, 1000000000000000100, -1000000000000000100,
];
for (const x of edge) {
  decimal(x);
  for (const digits of [0, 1, 2, 17, 50, 99, 100]) precision(x, digits);
  for (let base = 2; base <= 36; base++) radix(x, base);
}
for (let n = -10000; n <= 10000; n++) {
  decimal(n);
  radix(n, 2 + ((n + 10000) % 35));
}
for (let exp = 0; exp < 2047; exp++) {
  const high = exp * 1048576;
  decimal(fromBits(high, 1));
  if (exp !== 0) {
    decimal(fromBits(high, 0));
    decimal(fromBits(high - 1, 4294967295));
  }
}
for (let i = 0; i < 20000; i++) {
  const x = fromBits(nextWord(), nextWord());
  decimal(x);
  if (i < 3000) precision(x, nextWord() % 101);
  if (i < 5000) radix(x, 2 + (nextWord() % 35));
}

const parsing = [
  "", " ", "+", "-", ".", ".5", "5.", "+1.e2", "-1.e-2", "1e", "1e+", "1e-", "1e+x",
  "1.2.3", "1_000", "1,000", "1 2", "00", "08", "-0", "-.0", "-0e10", "-0e500",
  "-1e-999", "1e999", "Infinity", "+Infinity", "-Infinity", "Infinityfoo", "infinity",
  "inf", "NaN", "+NaN", "0xff", "+0xff", "-0xff", "0x", "0XfF", "0xffz", "0b101",
  "0B011", "0B012", "0o777", "0O100", "0O8", "0x20000000000001", "0x20000000000003",
  "0x" + "f".repeat(256), "0x" + "f".repeat(256) + "!", "0x" + "0".repeat(512) + "1",
  "0x" + "f".repeat(13) + "8" + "0".repeat(242),
  "0x" + "f".repeat(13) + "7" + "f".repeat(242),
  "9007199254740993", "9007199254740995", "1.00000000000000011102230246251565404236316680908203125",
  "1.00000000000000011102230246251565404236316680908203125" + "0".repeat(800) + "1",
  "1.00000000000000011102230246251565404236316680908203124" + "9".repeat(800),
  "2.2250738585072011e-308", "2.2250738585072012e-308", "1.7976931348623158e308",
  "1.7976931348623159e308", "2.4703282292062327e-324", "2.4703282292062328e-324",
  "0." + "0".repeat(900) + "1e901", "1" + "0".repeat(900) + "e-900",
  "1\u0000junk", "0b11\u0000junk", "\u0000", "2\u200b", "２", "١", "\ud800", "7\ud800",
];
for (const sample of parsing) {
  for (const base of [0, 2, 3, 8, 10, 16, 32, 36, 37]) parse(sample, base);
}
for (const space of [
  "\u0009", "\u000a", "\u000b", "\u000c", "\u000d", " ", "\u00a0", "\u1680", "\u2000",
  "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009",
  "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", "\u0085", "\u180e", "\u200b",
]) {
  parse(space, 0);
  parse(space + "-123.45" + space, 10);
  parse(space + "Infinity" + space, 0);
}

const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
for (let i = 0; i < 4000; i++) {
  let digits = "";
  const len = 1 + nextWord() % 108;
  for (let j = 0; j < len; j++) digits += alphabet[nextWord() % 10];
  const point = nextWord() % (len + 1);
  const exponent = (nextWord() % 801) - 400;
  const signed = (i % 2 === 0 ? "-" : "+") + digits.slice(0, point) + "." + digits.slice(point);
  parse(signed + "e" + exponent + (i % 3 === 0 ? "suffix" : ""), 10);
  const base = 2 + nextWord() % 35;
  let other = "";
  for (let j = 0; j < len; j++) other += alphabet[nextWord() % base];
  const prefix = base === 2 ? "0b" : base === 8 ? "0o" : base === 16 ? "0x" : "";
  parse(prefix + other, base);
}

// Decimal inputs the fast paths see most. 16-17 significant digits (shortest and fixed-precision
// round trips of random doubles), the same digits with leading zeros or padded to long mantissas, and
// exponents past the binary64 range in both directions.
for (let i = 0; i < 3000; i++) {
  const x = Math.abs(fromBits(nextWord(), nextWord()));
  if (!(x < Infinity)) continue;
  const shortest = x.toString();
  parse(shortest, 10);
  parse(x.toPrecision(16), 10);
  parse(x.toPrecision(17), 10);
  parse("-000" + shortest, 10);
  if (i % 4 === 0) parse(x.toPrecision(100), 10);
  if (i % 4 === 1) parse(x.toPrecision(17) + "0".repeat(nextWord() % 400), 10);
  const digits = String(nextWord() % 100000000) + String(nextWord() % 100000000) + String(nextWord() % 10);
  const exponent = 290 + (nextWord() % 60);
  parse("0." + digits + "e" + exponent, 10);
  parse(digits + "e-" + (exponent + 30), 10);
  parse("0." + "0".repeat(nextWord() % 40) + digits, 10);
  parse(digits.slice(0, 1) + "." + digits.slice(1) + "e" + (i % 2 === 0 ? "" : "-") + String(nextWord()), 10);
}

for (const input of [
  "", "Σ", "ΑΣ", "ΑΣΑ", "A\u0345Σ\u0345", "A\u0345Σ\u0345B", "\u0345Σ", "A.Σ", "A:Σ-A",
  "A Σ", "𐐀ΣΣ", "İΣ", "Straße ﬁ ﬃ", "\ud800Σı\udc00", "Σ𐐀:Σ\u0301",
]) {
  console.log("case\t" + units(input) + "\t" + units(input.toUpperCase()) + "\t" + units(input.toLowerCase()));
}
