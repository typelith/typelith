const Point = class {
  static created = 0;
  constructor(public x: number, public y: number) {
    Point.created++;
  }
  norm(): number {
    return Math.hypot(this.x, this.y);
  }
};
const Named = class Inner {
  static make(): Inner {
    return new Inner(1);
  }
  constructor(readonly v: number) {}
  twice(): Inner {
    return new Inner(this.v * 2);
  }
};
class Base {
  hello(): string {
    return "base";
  }
}
const Derived = class extends Base {
  override hello(): string {
    return "derived+" + super.hello();
  }
};
const Sub = class extends Derived {};
function factory(): number {
  const Local = class {
    static count = 100;
    static bump(): number {
      return ++Local.count;
    }
  };
  return Local.bump();
}
const p = new Point(3, 4);
console.log(p.norm(), Point.created, Named.make().twice().v, new Sub().hello(), factory());
