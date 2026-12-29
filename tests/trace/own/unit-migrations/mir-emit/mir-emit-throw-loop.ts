let c6 = 0, fin6 = 0;
while (c6 < 2) {
  try { c6 += 1; throw 'ex1'; } finally { fin6 = 1; continue; }
}
class Box { n = 0; }
function f(b: Box): number {
  let fin = 0;
  while (b.n < 3) {               // b.n is written only inside the try, which always throws
    try { b.n += 1; throw 'ex'; } catch (e) { fin++; continue; }
  }
  return b.n * 10 + fin;
}
console.log(c6, fin6, f(new Box()));
export {};
