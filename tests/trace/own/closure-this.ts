// Arrow functions inside methods capture `this`.
class Timer {
  ticks = 0;
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  makeTicker(): () => number {
    return () => {
      this.ticks++;
      return this.ticks;
    };
  }
  labelAll(xs: number[]): string[] {
    return xs.map((x) => `${this.name}:${x}`);
  }
  sumWith(xs: number[]): number {
    let s = 0;
    xs.forEach((x) => {
      s += x * this.ticks;
    });
    return s;
  }
}
const t = new Timer("t1");
const tick = t.makeTicker();
tick();
tick();
console.log(t.ticks, tick(), t.ticks);
console.log(t.labelAll([1, 2]).join(" "));
console.log(t.sumWith([1, 2, 3]));
class Outer {
  v = 5;
  nested(): () => () => number {
    return () => () => this.v * 2;
  }
}
const o = new Outer();
const f = o.nested()();
o.v = 21;
console.log(f());
