// Classes as values: identity (`===`, switch, Map / Set keys, indexOf), class values in arrays and object
// fields, captured by closures and carried across `await`, `instanceof` with a class value on the right, class
// expressions as values, and `this` in a static method used as a value.

class A {
  static self(): typeof A {
    return this;
  }
  tag(): string {
    return "a";
  }
}
class B extends A {
  override tag(): string {
    return "b";
  }
}
const C = class extends B {
  override tag(): string {
    return "c";
  }
};

function which(k: typeof A): string {
  switch (k) {
    case A:
      return "is A";
    case B:
      return "is B";
    default:
      return k === C ? "is C" : "other";
  }
}

const list: (typeof A)[] = [A, B, C, B];
console.log(list.map(which).join(", "), list.indexOf(B), list.lastIndexOf(B), list.includes(C));
console.log(A.self() === A, B.self() === B, C.self() === B, (C.self() as typeof A) === C);
const set = new Set<typeof A>(list);
console.log(set.size, set.has(A), set.has(C));

type Entry = { name: string; make: typeof A; count: number };
const entries: Entry[] = list.map((k, i) => ({ name: k.name, make: k, count: i }));
console.log(entries.map((e) => `${e.name}:${new e.make().tag()}:${e.count}`).join(" "));

function counterFor(k: new () => A): () => string {
  let n = 0;
  return () => {
    n++;
    return `${new k().tag()}${n}`;
  };
}
const fs = [counterFor(B), counterFor(C), counterFor(A)];
console.log(fs.map((f) => f() + f()).join(" "));

function isA(x: unknown, k: typeof A): boolean {
  return x instanceof k;
}
const objs: A[] = [new A(), new B(), new C()];
for (const k of [A, B, C]) console.log(k.name, objs.map((o) => isA(o, k)).join(","));

async function step(k: typeof A, delay: number): Promise<string> {
  await null;
  for (let i = 0; i < delay; i++) await null;
  const o = new k();
  return `${k.name}/${o.tag()}/${o.constructor === k}`;
}
Promise.all([step(C, 2), step(A, 0), step(B, 1)]).then((r) => console.log(r.join(" ")));

const pick = (i: number): typeof A => (i === 0 ? A : i === 1 ? B : C);
let total = "";
for (let i = 0; i < 6; i++) total += new (pick(i % 3))().tag();
console.log(total, pick(1) === B, pick(2) !== pick(1));
