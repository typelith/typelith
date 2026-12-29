// PERF2: module-level let / const that only the module's top-level code uses are locals of the init function.
// Mixed with ones a function, an arrow, a class or an export also uses (those stay global slots), across loops, try / catch,
// switch, labelled breaks, and writes inside conditions.
let s = 0x12345678;
let bits = 0;
let h = 0;
const table: number[] = [];
for (let i = 0; i < 20000; i++) {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  bits += s & 1;
  h = (h * 31 + (s & 0xff)) | 0;
  if (i % 4096 === 0) table.push(h);
}
console.log(bits, h, table.join(","));

let viaArrow = 1;
const bump = (): number => (viaArrow += 2);
bump();
console.log(viaArrow, bump());

let viaFunction = "a";
function grow(): string { viaFunction += "b"; return viaFunction; }
console.log(grow(), viaFunction);

let viaClass = 10;
class Reader { get v(): number { return viaClass; } }
viaClass++;
console.log(new Reader().v);

export const exported = [5];
exported[0]! *= 3;
console.log(exported[0]);

let caught = "none";
try {
  if (bits > 0) throw new Error("boom");
} catch (e) {
  caught = (e as Error).message;
} finally {
  caught += "!";
}
console.log(caught);

let picked = 0;
switch (h & 3) {
  case 0: picked = 10; break;
  case 1: picked = 11; break;
  default: picked = 12;
}
let found = -1;
outer: for (let a = 0; a < 10; a++) {
  for (let b = 0; b < 10; b++) {
    if (a * b === 42) { found = a * 10 + b; break outer; }
  }
}
let cond = 0;
if ((cond = picked) > 10 && (found += 1) > 0) cond += found;
console.log(picked, found, cond);
