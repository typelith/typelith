// Exercise repeated literal evaluation, failure after an ASCII prefix and wide captures.
const inputs = ["entry=12345", "no match in this field", "表 entry=42", "entry=0"];
let total = 0;
for (let i = 0; i < 100000; i++) {
  const s = inputs[i & 3]!;
  if (/entry=/.test(s)) {
    const m = /entry=(\d+)/.exec(s);
    if (m) total += m.index + m[1]!.length;
  }
}
console.log(total);
