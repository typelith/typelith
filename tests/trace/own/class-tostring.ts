// a class's own toString() used by String(x), template strings and string concatenation
class A {
  constructor(readonly v: string) {}
  toString(): string {
    return "A(" + this.v + ")";
  }
}
class B extends A {
  override toString(): string {
    return "B<" + super.toString() + ">";
  }
}
class Plain {
  x = 1;
}
class MyErr extends Error {
  constructor(m: string) {
    super(m);
    this.name = "MyErr";
  }
}
const a: A | null = new A("a");
console.log(String(a), `${a}`, "x" + String(new B("b")));
const items: unknown[] = [new A("1"), new B("2"), new Plain(), new MyErr("boom"), 3, "s"];
for (const it of items) console.log(String(it));
console.log([new A("p"), new A("q")].join("|"));
