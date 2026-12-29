// The polymorphic `this` type in return position (three.js math style): fluent chains through a subclass
// hierarchy, `clone()` / `copy(v: this)`, interfaces with `this` results, an abstract-like base, a generic class

class Vec2 {
  x = 0;
  y = 0;
  set(x: number, y: number): this { this.x = x; this.y = y; return this; }
  add(v: Vec2): this { this.x += v.x; this.y += v.y; return this; }
  multiplyScalar(s: number): this { this.x *= s; this.y *= s; return this; }
  copy(v: this): this { this.x = v.x; this.y = v.y; return this; }
  // three.js writes `new this.constructor().copy(this)`; without class values each class makes its own copy
  clone(): this { return this.make().copy(this); }
  protected make(): this { return new Vec2() as this; }
  length(): number { return Math.sqrt(this.x * this.x + this.y * this.y); }
  toString(): string { return `(${this.x}, ${this.y})`; }
}

class Vec3 extends Vec2 {
  z = 0;
  setZ(z: number): this { this.z = z; return this; }
  override multiplyScalar(s: number): this { super.multiplyScalar(s); this.z *= s; return this; }
  override copy(v: this): this { super.copy(v); this.z = v.z; return this; }
  protected override make(): this { return new Vec3() as this; }
  override toString(): string { return `(${this.x}, ${this.y}, ${this.z})`; }
}

class Vec4 extends Vec3 {
  w = 1;
  setW(w: number): this { this.w = w; return this; }
  override copy(v: this): this { super.copy(v); this.w = v.w; return this; }
  protected override make(): this { return new Vec4() as this; }
  override toString(): string { return `(${this.x}, ${this.y}, ${this.z}, ${this.w})`; }
}

// chains: each step returns the receiver's own class, so subclass members stay reachable
const a = new Vec3().set(1, 2).setZ(3).add(new Vec2().set(10, 20)).multiplyScalar(2);
console.log(a.toString(), a.z, a instanceof Vec3);
const b = new Vec4().set(1, 1).setZ(2).setW(5).multiplyScalar(3).setW(7);
console.log(b.toString(), b.w);

// clone / copy keep the class
const c = b.clone();
console.log(c.toString(), c instanceof Vec4, c !== b, c.w);
const d = new Vec3().copy(a).setZ(-1);
console.log(d.toString(), a.toString());
const e = a.clone().set(0, 0);
console.log(e.toString(), e.z, a.toString());

// the same methods through a base-class view return the base view
const views: Vec2[] = [new Vec2().set(3, 4), new Vec3().set(3, 4).setZ(12), b];
for (const v of views) console.log(v.clone().multiplyScalar(2).toString(), v.length());

// a value typed `this` in a local, a closure returning `this`, a generic identity on `this`
function id<T>(x: T): T { return x; }
class Counter {
  n = 0;
  inc(): this { const self: this = this; self.n++; return self; }
  incTwice(): this { const step = () => this.inc(); step(); return step(); }
  same(): this { return id(this); }
}
class NamedCounter extends Counter {
  name = "nc";
  label(): string { return this.name + ":" + this.n; }
}
const nc = new NamedCounter().inc().inc();
console.log(nc.incTwice().label(), nc.same().inc().label(), nc.incTwice() === nc);

// interfaces with a `this` result
interface Builder {
  add(part: string): this;
  build(): string;
}
class Path implements Builder {
  parts: string[] = [];
  add(part: string): this { this.parts.push(part); return this; }
  build(): string { return this.parts.join("/"); }
}
class Url extends Path {
  scheme = "https";
  secure(on: boolean): this { this.scheme = on ? "https" : "http"; return this; }
  override build(): string { return this.scheme + "://" + super.build(); }
}
function twice(bld: Builder, p: string): Builder { return bld.add(p).add(p); }
console.log(new Url().add("a").secure(false).add("b").build());
console.log(twice(new Path(), "x").add("y").build(), twice(new Url().secure(true), "z").build());

// an abstract-like base: the base method is a default that subclasses replace, results keep the subclass
class Shape {
  scale = 1;
  resize(k: number): this { this.scale *= k; return this; }
  describe(): string { throw new Error("describe() is not implemented"); }
  touch(): this { return this; }
}
class Circle extends Shape {
  r = 1;
  override describe(): string { return "circle r=" + this.r * this.scale; }
  radius(r: number): this { this.r = r; return this; }
}
class Square extends Shape {
  side = 2;
  override describe(): string { return "square side=" + this.side * this.scale; }
  override touch(): this { this.side++; return this; }
}
const shapes: Shape[] = [new Circle().radius(3).resize(2), new Square().touch().resize(0.5)];
for (const s of shapes) console.log(s.touch().describe());
try { new Shape().resize(2).describe(); } catch (err) { console.log("caught", (err as Error).message); }

// a generic class with `this` results, and a subclass that fixes the type argument
class Box<T> {
  v: T;
  history: T[] = [];
  constructor(v: T) { this.v = v; }
  put(v: T): this { this.history.push(this.v); this.v = v; return this; }
  peek(): T { return this.v; }
}
class NumBox extends Box<number> {
  inc(): this { return this.put(this.v + 1); }
}
const nb = new NumBox(1).put(5).inc().put(10).inc();
console.log(nb.peek(), nb.history.join(","));
const sb = new Box<string>("a").put("b").put("c");
console.log(sb.peek(), sb.history.join(","));

// `this | null` / `this | undefined` results and an accessor typed `this`
class Link {
  next: Link | null = null;
  tag: string;
  constructor(tag: string) { this.tag = tag; }
  orNull(on: boolean): this | null { return on ? this : null; }
  orUndef(on: boolean): this | undefined { return on ? this : undefined; }
  get self(): this { return this; }
}
class TaggedLink extends Link {
  extra = "+";
}
const tl = new TaggedLink("t");
console.log(tl.orNull(true)?.extra, tl.orNull(false)?.extra, tl.orUndef(true)?.extra, tl.orUndef(false) === undefined, tl.self.extra);

// a type computed from `this`: what Object.freeze(this) returns (`Readonly<this>`)
class Sealed {
  readonly name: string;
  #uses = 0;
  constructor(name: string) { this.name = name; }
  close() { return Object.freeze(this); }
  closeQuietly(): void { Object.freeze(this); }
  use(): string { return this.name + ":" + ++this.#uses; }
}
class SealedPair extends Sealed {
  other = "o";
  both(): string { return this.name + "+" + this.other; }
}
class Final {
  readonly at: number;
  constructor(at: number) { this.at = at; Object.freeze(this); }
}
class SealedBox<T> {
  constructor(readonly value: T) {}
  close() { return Object.freeze(this); }
}
const sealed = new Sealed("s");
const closed = sealed.close();
console.log(closed.name, closed.use(), closed.use(), Object.isFrozen(sealed), Object.is(closed, sealed), closed instanceof Sealed);
const quiet = new Sealed("q");
console.log(Object.isFrozen(quiet));
quiet.closeQuietly();
console.log(Object.isFrozen(quiet), quiet.use());
const pair = new SealedPair("p").close();
console.log(pair.name, pair.other, pair.both(), pair.use());
console.log(new Final(3).at, Object.isFrozen(new Final(4)));
const box = new SealedBox(["a", "b"]).close();
console.log(box.value.length, box.value.join("-"), Object.isFrozen(box), Object.isFrozen(box.value));
