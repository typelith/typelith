// Object literals with accessors or `this` methods are instances of an anonymous final class (//): class dispatch through structural and interface receivers, captured locals carried by
// the instance (a value field, a shared cell written by a member), an arrow capturing the member's receiver.
interface Shape {
  readonly area: number;
  scale(k: number): void;
  describe(): string;
}

class Square implements Shape {
  side: number;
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

function circle(r: number, name: string): Shape {
  return {
    get area(): number {
      return 3 * r * r;
    },
    scale(k: number): void {
      if (this.area > 0) r *= k;
    },
    describe(): string {
      return name + " " + this.area;
    },
  };
}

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
      this.step = 1;
    },
    set by(v: number) {
      this.step = v;
    },
    later(): () => number {
      return () => count * 100 + this.step;
    },
  };
}

const account = {
  balance: 10,
  deposit(n: number): number {
    this.balance += n;
    return this.balance;
  },
  get doubled(): number {
    return this.balance * 2;
  },
  set reset(v: number) {
    this.balance = v;
  },
};

const shapes: Shape[] = [new Square(2), circle(1, "circle")];
for (const s of shapes) {
  s.scale(2);
  console.log(s.describe(), s.area);
}
const c = counter(5);
c.by = 2;
console.log(c.inc(), c.inc());
const later = c.later();
c.reset();
console.log(c.inc(), later());
account.deposit(5);
account.reset = 1;
console.log(account.deposit(2), account.doubled);
