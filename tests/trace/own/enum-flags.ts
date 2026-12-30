// Arithmetic on a numeric enum gives a value of the enum that is none of its members, which TypeScript allows.
enum F { None = 0, A = 1, B = 2, C = 4 }
function show(f: F): string { return `f=${f}`; }
const g: (f: F) => string = show;
const seven: number = 7;
console.log(g(F.A | F.B), g(F.A), g(seven));
class Holder { flags: F = F.A; add(f: F): this { this.flags |= f; return this; } has(f: F): boolean { return (this.flags & f) !== 0; } }
const h = new Holder().add(F.C);
console.log(h.flags, h.has(F.C), h.has(F.B));
const list: F[] = [F.A, F.A | F.C];
console.log(list.map((f) => f & ~F.A), JSON.stringify({ f: list[1] }));
const boxed: unknown = F.B | F.C;
console.log(boxed as F, (boxed as F) === (F.B | F.C));
function maybe(f: F | undefined): number { return f ?? -1; }
const m: (f: F | undefined) => number = maybe;
console.log(m(undefined), m(F.A | F.B));
enum Text { X = "x", Y = "y" }
const t: (v: Text) => string = (v) => v;
console.log(t(Text.X));
// Ruling out one member leaves more than the others.
function notNone(f: F): string { return f !== F.None ? g(f) : "none"; }
console.log(notNone(F.A | F.C), notNone(F.None));
function byMember(f: F): string {
  if (f === F.A) return "A";
  const rest = f, pair = { rest, all: [f] };
  switch (f) {
    case F.B: return "B";
    case F.C: return "C";
    default: return `${g(rest)} ${JSON.stringify(pair)} ${f}`;
  }
}
console.log(byMember(F.A), byMember(F.C), byMember(F.B | F.C));
enum Two { No = 0, Yes = 1 }
const two = (v: Two): string => { if (v === Two.No) return "no"; const y = v; return `${y}`; };
console.log(two(Two.Yes), two(Two.Yes << 2));
