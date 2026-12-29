// Inside the subset: the pass reports nothing here.
class Animal {
  constructor(readonly name: string) {}
  speak(): string { return `${this.name} speaks`; }
}
class Dog extends Animal {
  override speak(): string { return `${super.speak()} (woof)`; }
}
const pets: Animal[] = [new Dog("rex"), new Animal("cat")];
const lines = pets.map((p) => p.speak());
const keys: Record<string, number> = { a: 1, b: 2 };
for (const k of Object.keys(keys)) lines.push(k);
const re = /a(b)?c/g;
const arr = [1, 2, 3];
arr.length = 0;
const call = ((x: number): number => x * 2).call(undefined, 4);
console.log(lines.join(","), re.test("ac"), arr.length, call, keys["a"] ?? 0, pets[0] === null);

class TaggedCollection {
  readonly [Symbol.toStringTag] = "TaggedCollection";
}
const tagged = new TaggedCollection();
console.log(tagged[Symbol.toStringTag]);

// the neighbours of rewritten.ts's sinks that keep their meaning
class Held<T> { constructor(public v: T) {} }
type Frozen<T> = { readonly v: T };
class Me { n = 1; m(): number { return this.n; } }
export function same(s: Held<string>, w: Held<string> | undefined, f: Frozen<string>): Frozen<string | number> {
  w ??= s;
  const me = new Me();
  const { m } = me;
  console.log(m.call(me), w.v);
  return f;
}
export function* again(s: Held<string>): Generator<Held<string>> { yield s; }
