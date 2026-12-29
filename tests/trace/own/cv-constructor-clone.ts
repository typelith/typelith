// Classes as values, three.js shaped: `clone()` written once on the base class as
// `new (this.constructor as typeof Object3D)(...).copy(this)`, `this.constructor.name` for type names, and
// `x.constructor === C` checks. Mesh and SkinnedMesh are only ever constructed by clone() (through the value that
// `.constructor` returns), apart from the one original each.

class Object3D {
  static count = 0;
  name: string;
  children: Object3D[] = [];
  constructor(name: string) {
    this.name = name;
    Object3D.count++;
  }
  copy(source: Object3D): Object3D {
    this.name = source.name + "'";
    for (const c of source.children) this.children.push(c.clone());
    return this;
  }
  clone(): Object3D {
    const C = this.constructor as typeof Object3D;
    return new C(this.name).copy(this);
  }
  get type(): string {
    return this.constructor.name;
  }
  add(c: Object3D): Object3D {
    this.children.push(c);
    return this;
  }
  print(depth: number): string {
    let s = `${"  ".repeat(depth)}${this.type} ${this.name}\n`;
    for (const c of this.children) s += c.print(depth + 1);
    return s;
  }
}

class Mesh extends Object3D {
  geometry: number[];
  constructor(name: string, geometry: number[] = [1, 2, 3]) {
    super(name);
    this.geometry = geometry;
  }
  override copy(source: Object3D): Object3D {
    super.copy(source);
    if (source instanceof Mesh) this.geometry = source.geometry.map((x) => x * 10);
    return this;
  }
}

class SkinnedMesh extends Mesh {
  bones = 2;
  override print(depth: number): string {
    return super.print(depth).trimEnd() + ` bones=${this.bones} geo=${this.geometry.join("/")}\n`;
  }
}

class Group extends Object3D {}

const scene = new Group("scene").add(new Mesh("m", [7])).add(new Group("g").add(new SkinnedMesh("sk")));
const copy = scene.clone();
console.log(scene.print(0) + copy.print(0));
const kids = copy.children;
console.log(kids.map((k) => k.constructor === Mesh).join(","), kids[1]!.children[0]!.constructor === SkinnedMesh);
console.log(copy.constructor === Group, copy instanceof Group, (copy.constructor as typeof Object3D) === Object3D);
console.log(Object3D.count, copy.type, new SkinnedMesh("x").type);

// the constructor of an element, kept and used later
const ctors: Function[] = [];
for (const k of kids) ctors.push(k.constructor);
const again = (ctors[0] as typeof Mesh);
const m2 = new again("again", [4, 5]);
console.log(m2.print(0).trim(), m2 instanceof Mesh, ctors[1] === Group, ctors[0] === ctors[0]);
