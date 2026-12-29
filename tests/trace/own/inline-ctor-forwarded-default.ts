// The forwarding constructor and `@new` factory synthesized for a subclass without a constructor (t6-classes) receive, through the parent's optional parameter, the undefined that `new` fills in: the binding type must be
// `T | undefined` (same as the binding of the parent's `g: T = …`). Otherwise release widens undefined to T when inlining the constructor (a type lie; the unboxing check of m4 throws
// TypeError, own/cv-constructor-clone).
class A {
  name: string;
  constructor(name: string) { this.name = name; }
}
class M extends A {
  geometry: number[];
  constructor(name: string, geometry: number[] = [1, 2, 3]) {
    super(name);
    this.geometry = geometry;
  }
}
class S extends M {
  bones = 2;
}
const s = new S("sk");
const t = new S("t", [4, 5]);
console.log(s.name, s.geometry.join(","), s.bones, t.geometry.join(","));
