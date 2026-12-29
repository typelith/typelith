// The polymorphic `this` type in parameter and field position, used honestly (the same output as Node):
// fields typed `this` / `this | null`, `copy(v: this)` overrides called with the receiver's own class, interfaces
// with `this` parameters, optional `this` parameters, setters

class TreeNode {
  name: string;
  parent: this | null = null;
  first: this | undefined = undefined;
  root: this;
  constructor(name: string) { this.name = name; this.root = this; }
  attach(child: this): this {
    child.parent = this;
    child.root = this.root;
    if (this.first === undefined) this.first = child;
    return this;
  }
  path(): string { return this.parent === null ? this.name : this.parent.path() + "/" + this.name; }
  set owner(p: this) { this.parent = p; }
}
class Elem extends TreeNode {
  tag = "div";
  depth(): number { return this.parent === null ? 0 : this.parent.depth() + 1; }
}
const html = new Elem("html");
const body = new Elem("body");
const p = new Elem("p");
html.attach(body);
body.attach(p);
console.log(p.path(), p.depth(), p.root.tag, p.parent!.tag, html.first!.name, body.first?.tag);
const span = new Elem("span");
span.owner = p;
console.log(span.path(), span.parent?.tag, span.root === span);
const { parent } = span;
console.log(parent === p, parent!.depth());
const up: Elem[] = [];
for (let n: Elem | null = span; n !== null; n = n.parent) up.push(n);
console.log(up.map((n) => n.tag + ":" + n.name).join(" "));

// copy(v: this) overridden at each level; honest callers pass the receiver's own class (also through a base view)
class Color {
  r = 0;
  g = 0;
  b = 0;
  setRGB(r: number, g: number, b: number): this { this.r = r; this.g = g; this.b = b; return this; }
  copy(c: this): this { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  equals(c: this): boolean { return this.r === c.r && this.g === c.g && this.b === c.b; }
  lerp(c: this, t: number): this {
    this.r += (c.r - this.r) * t;
    this.g += (c.g - this.g) * t;
    this.b += (c.b - this.b) * t;
    return this;
  }
  str(): string { return `${this.r},${this.g},${this.b}`; }
}
class ColorA extends Color {
  a = 1;
  setA(a: number): this { this.a = a; return this; }
  override copy(c: this): this { super.copy(c); this.a = c.a; return this; }
  override equals(c: this): boolean { return super.equals(c) && this.a === c.a; }
  override str(): string { return super.str() + "," + this.a; }
}
const c1 = new ColorA().setRGB(1, 2, 3).setA(0.5);
const c2 = new ColorA().copy(c1);
console.log(c2.str(), c2.equals(c1), c1.equals(new ColorA()));
const base: Color = c2;
const same: Color = new ColorA().setRGB(1, 2, 3).setA(0.5);
console.log(base.equals(same), base.copy(same).str());
console.log(new ColorA().setRGB(0, 0, 0).lerp(new ColorA().setRGB(10, 20, 30), 0.5).setA(2).str());
const plain = new Color().setRGB(4, 5, 6);
console.log(new Color().copy(plain).equals(plain), new Color().lerp(plain, 1).str());

// interfaces with `this` parameters and an optional `this` parameter
interface Comparable {
  compareTo(o: this): number;
  maxWith(o?: this): this;
}
class Version implements Comparable {
  major: number;
  minor: number;
  constructor(major: number, minor: number) { this.major = major; this.minor = minor; }
  compareTo(o: this): number { return this.major !== o.major ? this.major - o.major : this.minor - o.minor; }
  maxWith(o?: this): this { return o === undefined || this.compareTo(o) >= 0 ? this : o; }
  str(): string { return this.major + "." + this.minor; }
}
class TaggedVersion extends Version {
  tag = "rc";
  override str(): string { return super.str() + "-" + this.tag; }
}
const vs = [new TaggedVersion(1, 2), new TaggedVersion(1, 10), new TaggedVersion(0, 99)];
let best = vs[0]!;
for (const v of vs) best = best.maxWith(v);
console.log(best.str(), best.tag, best.maxWith().str());
vs.sort((x, y) => x.compareTo(y));
console.log(vs.map((v) => v.str()).join(" "));
const cmp: Comparable = new Version(2, 0);
console.log(cmp.compareTo(new Version(1, 5)) > 0, cmp.maxWith(new Version(3, 1)) === cmp);

// a field typed `this` that each instance points back at itself through a subclass
class Selfish {
  me: this;
  constructor() { this.me = this; }
}
class MoreSelfish extends Selfish {
  k = 42;
}
const ms = new MoreSelfish();
console.log(ms.me.me.k, ms.me === ms);
