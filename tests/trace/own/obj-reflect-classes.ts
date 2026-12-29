// Object.keys / values / entries on class instances: fields in layout order, base class first.
class Base {
  id = 7;
  constructor(public name: string) {}
  greet(): string {
    return "hi " + this.name;
  }
}
class Derived extends Base {
  extra: boolean;
  constructor(name: string) {
    super(name);
    this.extra = true;
  }
}
class NoFields {
  m(): number {
    return 1;
  }
}
const d = new Derived("dee");
console.log(Object.keys(d));
console.log(Object.values(d));
console.log(Object.entries(new Base("bee")));
console.log(Object.keys(new NoFields()), new NoFields().m());
console.log(Object.keys(new Map<number, number>()), Object.keys(new Set<string>()));
class Custom extends Error {
  code = 42;
}
console.log(Object.keys(new Error("boom")), Object.keys(new Custom("x")));
console.log(d.greet());
