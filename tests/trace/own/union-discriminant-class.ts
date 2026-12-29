// Discriminated unions of classes with readonly kind tags.
class Lit {
  readonly kind = "lit";
  constructor(public v: number) {}
}
class Neg {
  readonly kind = "neg";
  constructor(public e: Ex) {}
}
class Bin {
  readonly kind = "bin";
  constructor(public op: string, public l: Ex, public r: Ex) {}
}
type Ex = Lit | Neg | Bin;
function ev(e: Ex): number {
  switch (e.kind) {
    case "lit":
      return e.v;
    case "neg":
      return -ev(e.e);
    case "bin": {
      const a = ev(e.l);
      const b = ev(e.r);
      return e.op === "+" ? a + b : e.op === "-" ? a - b : e.op === "*" ? a * b : a / b;
    }
  }
}
function show(e: Ex): string {
  if (e.kind === "lit") return String(e.v);
  if (e.kind === "neg") return `-(${show(e.e)})`;
  return `(${show(e.l)} ${e.op} ${show(e.r)})`;
}
const tree: Ex = new Bin("*", new Bin("+", new Lit(1), new Lit(2)), new Neg(new Bin("/", new Lit(9), new Lit(4))));
console.log(show(tree), "=", ev(tree));
