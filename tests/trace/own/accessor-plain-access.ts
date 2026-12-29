// accessor reads and writes on class receivers are written as plain GET / SET; core decides whether it is a field or an accessor
class Counter {
  private n = 0;
  log: string[] = [];
  get value(): number {
    this.log.push("get");
    return this.n;
  }
  set value(v: number) {
    this.log.push("set " + v);
    this.n = v;
  }
  set only(v: string) {
    this.log.push("only " + v);
  }
  get fn(): (k: number) => number {
    return (k: number): number => k + this.n;
  }
  bump(): number {
    this.value += 2;
    return this.value++;
  }
}
const c = new Counter();
c.value = 5;
console.log(c.value, c.bump(), c.value);
c.value *= 3;
console.log(c.value, c.fn(1));
c.only = "x";
console.log(c.only, c.log.join(","));
const r = (c.value = 40);
console.log(r, c.value);

// a subclass inherits accessors; read and write through a subclass receiver
class Sub extends Counter {
  extra = 1;
  get twice(): number {
    return this.value * 2;
  }
}
const s = new Sub();
s.value = 7;
console.log(s.value, s.twice, s.extra);

// the getter's return type differs from the setter's parameter type
class Loose {
  private v = 0;
  get x(): number {
    return this.v;
  }
  set x(a: number | string) {
    this.v = typeof a === "string" ? a.length : a;
  }
}
const l = new Loose();
l.x = "abcd";
console.log(l.x);
l.x = 9;
console.log(l.x + 1);

// nullable receivers and optional chaining
function maybe(k: Counter | null): number | undefined {
  return k?.value;
}
console.log(maybe(null), maybe(new Counter()));

// static accessors (resolved statically, no dispatch)
class Cfg {
  private static _level = 1;
  static get level(): number {
    return Cfg._level;
  }
  static set level(v: number) {
    Cfg._level = v;
  }
}
Cfg.level += 4;
console.log(Cfg.level);
