// Classes as values against the closed-world analyses that enumerate construction and call sites
// (compiler midend). Each block would print something else if the analysis it names still assumed
// that every construction is a static `new C(...)` and every static call is a direct `C.m(...)`:
//   1. constructor argument facts (summary / int-sig / sig-trim): direct `new P(int)` everywhere, `new v(2.5)` and
//      out-of-int32 values only through the value;
//   2. field facts with constructor defaults (summary ctorInit): `Lazy.value` is written by a constructor reached only
//      through `new v()`;
//   3. read/write summaries of calls (fxsum, GVN / LICM across a call): a constructor with a side effect on a global,
//      run through `new v()` between two reads of that global in a loop;
//   4. inline-dead: a constructor whose direct sites are all small and hot (inlined), also reached through the value;
//   5. reachability (RTA / TFA stubs) and the dead initializer of a static: `Hidden.make` and `Hidden.table` are
//      used only through a class value;
//   6. TFA cones / CHA: `Shape.area` devirtualized while `Disk` is constructed only through a value;
//   7. sig-trim of a static method that every direct call passes the same constant;
//   8. a subclass passed where the base class's constructor type is expected, its constructor taking fewer parameters.

let effects = 0;

class P {
  n: number;
  constructor(n: number) {
    this.n = n * 2;
  }
}
let acc = 0;
for (let i = 0; i < 100; i++) acc += new P(i).n;
const pv: new (n: number) => P = P;
console.log("1", acc, new pv(2.5).n, new P(3).n, new pv(-1e300).n, new pv(2 ** 31).n);

class Lazy {
  value: number;
  label = "lazy";
  constructor() {
    this.value = 7;
    effects++;
  }
}
function viaValue(k: new () => Lazy): number {
  const o = new k();
  return o.value + o.label.length;
}
console.log("2", viaValue(Lazy), effects);

class Bump {
  constructor() {
    effects += 10;
  }
}
function loop(k: new () => Bump): number {
  let seen = 0;
  for (let i = 0; i < 3; i++) {
    const before = effects;
    new k();
    seen += effects - before;
  }
  return seen;
}
console.log("3", loop(Bump), effects);

class Pt {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}
let sum = 0;
for (let i = 0; i < 50; i++) sum += new Pt(i, 1).x + new Pt(1, i).y;
const ptv: typeof Pt = Pt;
console.log("4", sum, new ptv(4, 5).y);

class Hidden {
  static table: number[] = Hidden.init();
  static init(): number[] {
    effects += 100;
    return [3, 1, 2];
  }
  static make(n: number): string {
    return `hidden${n}:${Hidden.table.join("")}`;
  }
}
const hv: typeof Hidden = Hidden;
console.log("5", hv.make(9), hv.table.length, effects);

abstract class Shape {
  abstract area(): number;
}
class Sq extends Shape {
  constructor(readonly s: number) {
    super();
  }
  area(): number {
    return this.s * this.s;
  }
}
class Disk extends Shape {
  constructor(readonly r: number) {
    super();
  }
  area(): number {
    return 3 * this.r * this.r;
  }
}
function total(shapes: Shape[]): number {
  let t = 0;
  for (const s of shapes) t += s.area();
  return t;
}
const kinds: (new (n: number) => Shape)[] = [Disk];
const shapes: Shape[] = [new Sq(2), new kinds[0]!(1), new Sq(3)];
console.log("6", total(shapes), shapes.map((s) => s.constructor === Disk).join(","));

class Scale {
  static times(x: number, k: number): number {
    return x * k;
  }
}
let st = 0;
for (let i = 0; i < 10; i++) st += Scale.times(i, 3);
const sv: typeof Scale = Scale;
console.log("7", st, sv.times(5, 7), [1, 2].map((x) => sv.times(x, -1)).join(","));

class Animal {
  constructor(readonly name: string, readonly legs: number) {}
  say(): string {
    return `${this.name}/${this.legs}`;
  }
}
class Bird extends Animal {
  constructor(name: string) {
    super(name, 2);
  }
  override say(): string {
    return "tweet " + super.say();
  }
}
function spawn(k: new (name: string, legs: number) => Animal, name: string): string {
  return new k(name, 4).say();
}
console.log("8", spawn(Animal, "cat"), spawn(Bird, "robin"));
