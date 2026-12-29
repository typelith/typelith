// Exact parseFloat / Number strings and safe integer parseInt boundaries.
const inputs = ["", " ", "\u00a0\ufeff-0\u2029", "\u1680+9007199254740993\u3000", "1e+", "1e-", ".e2", ".5trailing", "Infinityx", "-Infinity", "+Infinity", "NaN", "0x20000000000001", "-0x1", "0b100000000000000000000000000000000000000000000000000001", "0o777777777777777777", "5e-324tail", "2.2250738585072012e-308", "1e999999", "-1e-999999", "9007199254740991", "9007199254740992", "9007199254740993", "9007199254740995", "\ud800", "1\udc00", "\u00851"];
for (const s of inputs) {
  const f = parseFloat(s);
  const n = Number(s);
  console.log(s.length, f, 1 / f, n, 1 / n, parseInt(s, 10));
}
for (const s of ["-0", " +0x10tail", "0x", "0b10", "101junk", "zzzzzzzzzz", "2gosa7pa2gv", "2gosa7pa2gw", "11111111111111111111111111111111111111111111111111111", "100000000000000000000000000000000000000000000000000000", "100000000000000000000000000000000000000000000000000001"]) {
  for (const r of [0, 2, 10, 16, 36, 37, -1, 4294967306, NaN]) {
    const n = parseInt(s, r);
    console.log(s.length, r, n, 1 / n);
  }
}
const long = "0".repeat(10000) + "1.0000000000000002220446049250313080847263336181640625";
console.log(parseFloat(long), Number(long), parseInt("-" + "0".repeat(10000), 10));
class ParseInput {
  calls: number = 0;
  toString(): string {
    this.calls++;
    return "9007199254740993";
  }
}
const input = new ParseInput();
console.log(Number(input), input.calls);
console.log(parseFloat(String(input)), input.calls, parseInt(String(input), 10), input.calls);
