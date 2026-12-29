// Declared variance annotations (`in` / `out` / `in out`) on class and interface type parameters.
// TypeScript accepts these widenings; the program must behave exactly as under Node.
class Animal { name = "a"; }
class Dog extends Animal { bark(): string { return "woof"; } }
class Src<out T> {
  readonly v: T;
  constructor(v: T) { this.v = v; }
  get(): T { return this.v; }
}
class SubSrc<out T> extends Src<T> {
  twice(): [T, T] { return [this.v, this.v]; }
}
class Sink<in T> {
  seen: string[] = [];
  put(x: T): void { this.seen.push(typeof x); }
}
interface Reader<out T> { get(): T; }
interface Writer<in T> { put(x: T): void; }
interface Pipe<in out T> { get(): T; put(x: T): void; }

function widen(s: Src<Dog>): Src<Animal> { return s; }
function narrow(s: Sink<Animal>): Sink<Dog> { return s; }
function reader(s: Src<Dog> | null): Reader<Animal> | null { return s; }
function viaSub(s: SubSrc<Dog>): Src<Animal> { return s; }

const a: Src<Animal> = widen(new Src<Dog>(new Dog()));
console.log(a.get().name);
const k: Sink<Dog> = narrow(new Sink<Animal>());
k.put(new Dog());
console.log(k.seen.length);
console.log(reader(new Src<Dog>(new Dog()))?.get().name, reader(null));
console.log(viaSub(new SubSrc<Dog>(new Dog())).get().name);
const u: Src<Animal> | string = Math.random() > 2 ? "x" : new Src<Dog>(new Dog());
if (u instanceof Src) console.log(u.get().name);
const anyv: unknown = new SubSrc<Dog>(new Dog());
const s2 = anyv as Src<Animal>;
console.log(s2.get().name);
const w: Writer<Dog> = { put: (x: Animal) => { console.log("put", x.name); } };
w.put(new Dog());
const p: Pipe<Animal> = { get: () => new Dog(), put: (x: Animal) => {} };
console.log(p.get().name);
const rs: Reader<Animal>[] = [new Src<Dog>(new Dog()), new SubSrc<Animal>(new Animal())];
console.log(rs.map((r) => r.get().name).join(","));
