// @deviation: #1 — Checks downcasts and reports a TypeError when the declared type does not match.
class Animal {
  constructor(public name: string) {}
}
class Dog extends Animal {
  bark(): string {
    return "woof";
  }
}
class Cat extends Animal {}
const pets: Animal[] = [new Dog("rex"), new Cat("tom")];
for (const p of pets) {
  try {
    const d = p as Dog;
    console.log(p.name, "is a dog", d.name);
  } catch (e) {
    console.log(p.name, "cast failed", e instanceof TypeError);
  }
}
// A BigInt held as unknown and cast to number fails at the cast (V8JS lets the lie through and throws later, at the
// arithmetic: "Cannot convert a BigInt value to a number" / "Cannot mix BigInt and other types").
const held: unknown = 10n;
try {
  const n = held as number;
  console.log("cast passed", n + 1);
} catch (e) {
  console.log("bigint cast failed", e instanceof TypeError, (e as TypeError).message);
}
