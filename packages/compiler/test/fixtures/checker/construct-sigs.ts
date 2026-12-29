// Construct signatures and class values as types (formal Constructors.lean / ConstructorValues.lean /
// ConstructorUnion.lean): a constructor-typed parameter, a factory registry of `new () => T`, `typeof C` with
// statics, and a union of constructors.

abstract class Shape {
  static made = 0;
  abstract area(): number;
}
class Sq extends Shape {
  constructor(readonly s: number) {
    super();
    Shape.made++;
  }
  area(): number {
    return this.s * this.s;
  }
}
class Disk extends Shape {
  constructor(readonly r: number) {
    super();
    Shape.made++;
  }
  area(): number {
    return 3 * this.r * this.r;
  }
}

// 1. a constructor-typed parameter
function build(k: new (n: number) => Shape, n: number): Shape {
  return new k(n);
}

// 2. a factory registry
class Plugin {
  name(): string {
    return "plugin";
  }
}
class Loud extends Plugin {
  override name(): string {
    return "LOUD";
  }
}
const registry: Record<string, new () => Plugin> = { plain: Plugin, loud: Loud };
function make(key: string): string {
  const ctor = registry[key];
  return ctor === undefined ? "none" : new ctor().name();
}

// 3. typeof C with statics
class Counter {
  static total = 0;
  static bump(by: number): number {
    Counter.total += by;
    return Counter.total;
  }
  constructor(readonly start: number) {}
}
const counterClass: typeof Counter = Counter;
const c = new counterClass(4);
counterClass.bump(c.start);

// 4. a union of constructors
function pick(round: boolean): typeof Sq | typeof Disk {
  return round ? Disk : Sq;
}
const shapes: Shape[] = [build(Sq, 2), build(Disk, 1), new (pick(true))(2), new (pick(false))(3)];
console.log(shapes.map((s) => s.area()).join(","), make("plain"), make("loud"), make("x"), Counter.total, Shape.made);
