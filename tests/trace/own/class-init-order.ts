// Field initializer and constructor ordering across a hierarchy.
const log: string[] = [];
function note(s: string): number {
  log.push(s);
  return log.length;
}
class P {
  a = note("P.a");
  constructor() {
    note("P.ctor");
  }
}
class Q extends P {
  b = note("Q.b");
  c: number;
  constructor() {
    note("Q.ctor-before-super");
    super();
    this.c = note("Q.ctor-after-super");
  }
}
class R extends Q {
  d = note("R.d");
}
const r = new R();
console.log(log.join(" > "));
console.log(r.a, r.b, r.c, r.d);
// a subclass that declares a base field again defines it again (useDefineForClassFields); `declare` does not
class Written { kept: number | undefined = 1; lost: number | undefined = 1; }
class Again extends Written {
  declare kept: number | undefined;
  override lost: number | undefined;
  constructor() { super(); console.log(this.kept, this.lost); this.lost = 2; }
}
console.log(new Again().lost);
