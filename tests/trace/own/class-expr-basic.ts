// Class expressions: const-bound and named class expressions, statics, reflection.
const Point = class {
  static created = 0;
  constructor(public x: number, public y: number) { Point.created++; }
  norm(): number { return Math.hypot(this.x, this.y); }
};
const p = new Point(3, 4);
console.log(p.norm(), Point.created, p, p instanceof Point);
const Named = class Inner {
  static make(): Inner { return new Inner(1); }
  constructor(readonly v: number) {}
  twice(): Inner { return new Inner(this.v * 2); }
};
console.log(Named.make().twice().v, new Named(5));
console.log(JSON.stringify(new Point(1, 2)), Object.keys(new Named(3)));
