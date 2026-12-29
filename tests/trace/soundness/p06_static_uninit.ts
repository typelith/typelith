// @deviation: #29 — Applies to g and x, not the static fields. Node reads undefined for all four.
class S { static n: number; static s: string; }
console.log(S.n, S.s);
let g: number;
function rd(): number { return g; }
try { console.log(rd()); } catch (e) {
  if (!(e instanceof ReferenceError)) throw e;
  console.log(e.name, e.message);
}
g = 1;
function loc(): void {
  let x: number;
  const r = (): number => x;
  try { console.log(r()); } catch (e) {
    if (!(e instanceof ReferenceError)) throw e;
    console.log(e.name, e.message);
  }
  x = 2;
}
loc();
