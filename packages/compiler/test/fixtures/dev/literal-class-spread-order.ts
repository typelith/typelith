// Spreads in literal classes take values in source order: a later member's side effect changes the spread source, and `...o` is still its properties
// at the spread; a trailing spread is not copied.
function make(o: { a: number; c: string }): { a: number; c: string; b: number; readonly g: number } {
  return { ...o, b: (o.a = 99, 2), get g(): number { return this.a * 10; } };
}
const src = { a: 1, c: "x" };
const r = make(src);
console.log(r.a, r.c, r.b, r.g, src.a);
let calls = 0;
function next(): { a: number } {
  calls++;
  return { a: calls };
}
const s = { b: 7, ...next(), get sum(): number { return this.a + this.b; } };
console.log(s.a, s.b, s.sum, calls);
