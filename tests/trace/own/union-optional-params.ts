// Optional and default parameters on functions, methods and constructors.
class Rect {
  constructor(public w: number, public h: number = w) {}
  scale(k?: number): Rect {
    return new Rect(this.w * (k ?? 2), this.h * (k ?? 2));
  }
}
const sq = new Rect(3);
console.log(sq.w, sq.h, sq.scale().w, sq.scale(0.5).h);
function fmt(n: number, digits?: number, prefix: string = "$"): string {
  return prefix + (digits === undefined ? String(n) : n.toFixed(digits));
}
console.log(fmt(1.5), fmt(1.5, 2), fmt(1.5, 0, "€"), fmt(2, undefined, "#"));
function count(from: number = 0, to: number = from + 3): string {
  const out: number[] = [];
  for (let i = from; i < to; i++) out.push(i);
  return out.join(",");
}
console.log(count(), count(5), count(1, 2));
const opt = (a: string, b?: string): string => (b === undefined ? a : a + b);
console.log(opt("x"), opt("x", "y"));
