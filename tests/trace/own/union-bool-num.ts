// Unions of booleans, numbers and undefined in fields and arrays.
class Slot {
  v: number | boolean | undefined = undefined;
}
const s = new Slot();
const seq: (number | boolean | undefined)[] = [];
seq.push(s.v);
s.v = true;
seq.push(s.v);
s.v = 0;
seq.push(s.v);
s.v = 3.25;
seq.push(s.v);
s.v = false;
seq.push(s.v);
for (const x of seq) {
  const t = typeof x;
  const tr = x ? "T" : "F";
  console.log(x, t, tr);
}
function toNum(x: number | boolean | undefined): number {
  if (x === undefined) return -1;
  if (typeof x === "boolean") return x ? 1 : 0;
  return x;
}
console.log(seq.map(toNum).join(","));
