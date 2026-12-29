// fuzz F3 (docs/evidence/fuzz-20261029): `this` in an inherited static method / accessor is the class it is called
// through (reads, calls, writes, arrows, super calls, accessors, generators, async), not the declaring class.
class A {
  static n: number = 1;
  static tag: string = "A";
  static base(): string { return "A"; }
  static who(): string { return this.base() + "!" + String(this.n); }
  static inc(): number { return ++this.n; }
  static get label(): string { return `<${this.tag}>`; }
  static set label(v: string) { this.tag = v.toUpperCase(); }
  static later(): () => string {
    return (): string => this.base() + this.label;
  }
  static *gen(): Generator<string> {
    yield this.base();
    yield this.tag;
  }
  static async asy(): Promise<string> {
    await null;
    return this.who();
  }
  static plain(): string { return "plain"; }
  static chain(): string { return this.who() + "|" + this.plain(); }
}
class B extends A {
  static override n: number = 100;
  static override tag: string = "B";
  static override base(): string { return "B" + super.base(); }
  static sup(): string { return super.who(); }
}
class C extends B {
  static override n: number = 1000;
  static override tag: string = "C";
}
class D extends A {}
console.log(A.who(), B.who(), C.who(), D.who());
console.log(A.inc(), B.inc(), C.inc(), A.n, B.n, C.n);
console.log(A.label, B.label, C.label);
B.label = "bee";
console.log(A.tag, B.tag, C.tag, B.label);
C.label = "sea";
console.log(A.tag, B.tag, C.tag, C.label);
console.log(A.later()(), B.later()(), C.later()());
console.log([...A.gen()].join(","), [...B.gen()].join(","), [...C.gen()].join(","));
console.log(B.sup(), C.sup());
console.log(A.chain(), C.chain());
console.log(A.who.name, B.who.name, C.label.length);
async function main(): Promise<void> {
  console.log(await A.asy(), await B.asy(), await C.asy());
}
main().catch((e: unknown) => console.log("failed", e));
// the reduced fuzz program
class Sa59 {
  static n: number = 7;
  static base(): string {
    return "Sa59";
  }
  static who(): string {
    return this.base() + String(this.n);
  }
}
class Sb60 extends Sa59 {
  static override n: number = 2;
}
console.log(Sa59.who(), Sb60.who(), Sb60.n);
