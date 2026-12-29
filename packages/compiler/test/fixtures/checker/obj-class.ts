// Object literals with accessors or `this` methods are instances of an anonymous final class (//): captured locals, an interface shared with a class, key order, nested literals.
interface Shape {
  readonly area: number;
  scale(k: number): void;
  describe(): string;
}

class Square implements Shape {
  private side: number;
  constructor(side: number) {
    this.side = side;
  }
  get area(): number {
    return this.side * this.side;
  }
  scale(k: number): void {
    this.side *= k;
  }
  describe(): string {
    return "square " + this.area;
  }
}

// `r` is written by a closure (`scale` does not use `this`: a closure field), so the getter reads it through a cell;
// `name` is never written: a value carried by the instance.
function circle(r: number, name: string): Shape {
  return {
    get area(): number {
      return 3 * r * r;
    },
    scale(k: number): void {
      r *= k;
    },
    describe(): string {
      return name + " " + this.area;
    },
  };
}

// members writing a captured `let`; a nested literal class whose member reads it through the outer member
function counter(start: number) {
  let count = start;
  return {
    step: 1,
    inc(): number {
      count += this.step;
      return count;
    },
    reset(): void {
      count = 0;
    },
    set by(v: number) {
      this.step = v;
    },
    view() {
      return { label: "view", get value(): number { return count * 10 + this.label.length; } };
    },
  };
}

// key order: array-index keys first, then source order; a symbol-keyed generator method is not a string key
const keyed = {
  b: 1,
  2: "two",
  get a(): number {
    return this.b;
  },
  1: "one",
  m(): number {
    return this.b + 1;
  },
  *[Symbol.iterator](): Generator<number> {
    yield this.b;
  },
};

// a literal that refers to itself through its own (not yet initialized) binding
function selfRef() {
  const me = {
    n: 2,
    get twice(): number {
      return me.n * 2;
    },
  };
  return me;
}

const shapes: Shape[] = [new Square(2), circle(1, "circle")];
for (const s of shapes) {
  s.scale(2);
  console.log(s.describe(), s.area);
}
const c = counter(5);
c.by = 2;
console.log(c.inc(), c.inc(), c.view().value);
c.reset();
console.log(c.inc(), Object.keys(c).join(","), Object.keys(keyed).join(","), keyed.a, keyed.m(), [...keyed].join(","));
console.log(selfRef().twice);
