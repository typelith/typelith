// Results of the inlined charCodeAt (flat ASCII fast path) under -O2 for out-of-range, negative, NaN, >= 2^32 and fractional indices (the poison of fptoui
// must be frozen first).
const s = "abc";
const idx = [-1, NaN, 2 ** 32, 2 ** 32 + 1, -0, 0.5, 1.9, 2, 3, -(2 ** 31), Infinity, -Infinity, 4294967295];
const out: string[] = [];
for (const i of idx) out.push(String(s.charCodeAt(i)));
let sum = 0;
for (let k = -3; k < 6; k++) {
  const v = s.charCodeAt(k);
  if (v === v) sum += v;
}
console.log(out.join(","), sum, "".charCodeAt(0), "x".charCodeAt(NaN));
