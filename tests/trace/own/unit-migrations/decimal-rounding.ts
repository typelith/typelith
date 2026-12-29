// Short decimals near the fast-path length and exponent limits. Compare the IEEE
// bit patterns in small blocks so the checked-in Node reference stays compact.
let state = 12345;
function integer(lo: number, hi: number): number {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return lo + (state >>> 0) % (hi - lo + 1);
}

function decimal(i: number): string {
  const digits = integer(1, i % 5 === 0 ? 17 : 15);
  let s = "0".repeat(integer(0, 3));
  for (let k = 0; k < digits; k++) s += integer(0, 9);
  const dot = integer(0, s.length + 1);
  if (dot <= s.length) s = s.slice(0, dot) + "." + s.slice(dot);
  if (integer(0, 1)) {
    const exp = i % 3 === 0 ? integer(-45, 45) : integer(-25, 25);
    s += (integer(0, 1) ? "e" : "E") + (exp < 0 ? "-" : integer(0, 1) ? "+" : "") +
      String(Math.abs(exp)).padStart(integer(1, 3), "0");
  }
  return ["", "", "-", "+"][integer(0, 3)]! + s;
}

const bits = new DataView(new ArrayBuffer(8));
for (let start = 0; start < 300000; start += 1000) {
  let hash = 0;
  for (let i = start; i < start + 1000; i++) {
    const s = decimal(i);
    const x = Number(s);
    if (x !== parseFloat(s) || x !== Number.parseFloat(s)) throw new Error(s);
    bits.setFloat64(0, x === 0 ? 0 : x);
    hash = Math.imul(hash ^ bits.getUint32(0), 16777619);
    hash = Math.imul(hash ^ bits.getUint32(4), 16777619);
  }
  console.log(start, hash);
}
