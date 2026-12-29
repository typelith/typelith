// When C in `x instanceof C` statically names a class, HIR is HK_INSTANCEOF(x, C's DefRef) (not through the @new factory); when the right side is
// a run-time class value it stays instanceof.value; the target of `super(...)` is always the base class's DefRef, including in implicit constructors synthesized by the frontend.
class Shape {
  readonly sides: number;
  label = "shape";
  constructor(sides: number) {
    this.sides = sides;
  }
}
// implicit constructor: forwards the arguments to a base with an explicit constructor, then runs this class's field initializers
class Square extends Shape {
  extra = 4;
}
// one level further: the base's own constructor is synthesized too
class ColoredSquare extends Square {
  color = "red";
}
// implicit constructor of a class whose base has no constructor (fields only)
class Plain {
  n = 1;
}
class PlainChild extends Plain {
  m = 2;
}
class Box<T> {
  readonly value: T;
  constructor(value: T) {
    this.value = value;
  }
}
class NumBox extends Box<number> {
  doubled = 0;
}
class Brand {
  #mark = 0;
  static has(o: object): boolean {
    return #mark in o;
  }
  touch(): number {
    return this.#mark;
  }
  static same(o: unknown): boolean {
    return o instanceof this;
  }
}
class SubBrand extends Brand {}

const cs = new ColoredSquare(4);
console.log(cs.sides, cs.label, cs.extra, cs.color);
const pc = new PlainChild();
console.log(pc.n, pc.m);
const nb = new NumBox(21);
console.log(nb.value, nb.doubled);

const things: unknown[] = [new Shape(3), new Square(4), cs, pc, nb, new Brand(), new SubBrand(), "str", 7, null];
for (const t of things) {
  console.log(
    t instanceof Shape, t instanceof Square, t instanceof ColoredSquare, t instanceof Plain, t instanceof PlainChild,
    t instanceof Box, t instanceof NumBox, t instanceof Brand, t instanceof SubBrand,
  );
}
// instanceof in a closure: the tested value is a captured binding
function makeTest(x: unknown): () => boolean {
  return () => x instanceof Square;
}
console.log(makeTest(cs)(), makeTest(pc)());
// the right side is a run-time class value
const K: typeof Shape = Square;
console.log(cs instanceof K, new Shape(1) instanceof K);
// private brand checks and `instanceof this` in a static method (this is a run-time class value)
console.log(Brand.has(new SubBrand()), Brand.has(cs), new Brand().touch());
console.log(Brand.same(new SubBrand()), SubBrand.same(new Brand()), SubBrand.same(new SubBrand()));
