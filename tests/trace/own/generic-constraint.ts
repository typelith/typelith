// Generic constraints on interfaces and classes.
interface HasLen {
  length: number;
}
function longest<T extends HasLen>(a: T, b: T): T {
  return a.length >= b.length ? a : b;
}
console.log(longest("abc", "de"), longest([1, 2], [3, 4, 5]).join(","));
interface Named {
  name: string;
}
class Person {
  constructor(public name: string, public age: number) {}
}
class Pet {
  constructor(public name: string, public species: string) {}
}
function names<T extends Named>(xs: T[]): string {
  return xs.map((x) => x.name).join(",");
}
console.log(names([new Person("ann", 30), new Person("bob", 25)]), names([new Pet("rex", "dog")]));
abstract class Comparable<T> {
  abstract compareTo(o: T): number;
}
class Version extends Comparable<Version> {
  constructor(readonly major: number, readonly minor: number) {
    super();
  }
  compareTo(o: Version): number {
    return this.major !== o.major ? this.major - o.major : this.minor - o.minor;
  }
  show(): string {
    return `${this.major}.${this.minor}`;
  }
}
function maxOf<T extends Comparable<T>>(xs: T[]): T | undefined {
  let best: T | undefined = undefined;
  for (const x of xs) if (best === undefined || x.compareTo(best) > 0) best = x;
  return best;
}
const vs = [new Version(1, 2), new Version(2, 0), new Version(1, 10)];
console.log(maxOf(vs)?.show(), maxOf<Version>([])?.show());
function byKey<T>(xs: T[], key: (x: T) => number): T[] {
  return xs.slice().sort((a, b) => key(a) - key(b));
}
console.log(byKey(vs, (v) => v.minor).map((v) => v.show()).join(" "));
