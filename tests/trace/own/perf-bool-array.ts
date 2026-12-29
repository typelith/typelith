// PERF3 (arr.get / arr.set fast paths): a boolean[] literal is Int storage (i32 0 / 1), one grown from [] is
// Value storage. In-bounds reads and writes of true / false skip the runtime in both; appends, out-of-range reads and
// fractional indexes keep the runtime's rules.
function sieve(n: number): number {
  const flags: boolean[] = [];
  for (let i = 0; i <= n; i++) flags.push(true);
  flags[0] = false;
  flags[1] = false;
  for (let i = 2; i * i <= n; i++) {
    if (!flags[i]) continue;
    for (let k = i * i; k <= n; k += i) flags[k] = false;
  }
  let count = 0;
  for (let i = 0; i <= n; i++) if (flags[i]) count++;
  return count;
}
console.log(sieve(1000), sieve(2), sieve(0));

const bs: boolean[] = [true, false, true];
bs[3] = true; // append at length
console.log(bs.length, bs[3], bs[4], bs[-1], bs[1.5], bs.join());
const copy: boolean[] = bs.slice(1);
copy[0] = true;
console.log(copy.join(), bs.join(), copy.indexOf(false), copy.includes(true));
let toggles = 0;
const ring: boolean[] = [false, false, false, false];
for (let i = 0; i < 1000; i++) {
  const j = i & 3;
  ring[j] = !ring[j];
  if (ring[j]) toggles++;
}
console.log(toggles, ring.join());
// Value storage: scalar over scalar writes skip the runtime; a heap value on either side keeps the counted write
class Cell { n: number; constructor(n: number) { this.n = n; } }
const mixed: (Cell | number | boolean | undefined)[] = [];
for (let i = 0; i < 8; i++) mixed.push(i % 2 === 0 ? i : undefined);
for (let r = 0; r < 3; r++) {
  for (let i = 0; i < mixed.length; i++) {
    const cur = mixed[i];
    mixed[i] = cur instanceof Cell ? cur.n + r : typeof cur === "number" ? new Cell(cur * 10) : r % 2 === 0;
  }
}
console.log(mixed.map((x) => (x instanceof Cell ? `C${x.n}` : String(x))).join());
