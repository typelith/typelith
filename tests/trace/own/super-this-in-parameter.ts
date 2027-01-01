// `this` and `new.target` in arrow functions of a derived constructor that are made in the default of a parameter, before super() runs.
const name = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).name; } };
class Base { n: number; constructor(n: number) { if (n < 0) throw new Error("bad"); this.n = n; } }

class Default extends Base {
  own = 1;
  constructor(f: () => unknown = () => this.n + this.own, early = name(f)) {
    console.log(early, name(f));
    super(4);
    console.log(early, name(f));
  }
}
new Default();
new Default(() => "given");

class Pattern extends Base {
  own = 1;
  constructor({ f = () => this.n, g = () => () => this.own }: { f?: () => number; g?: () => () => number } = {}, ...rest: number[]) {
    console.log(name(f), name(g()), rest.length);
    try { super(-1); } catch { super(5); } finally { console.log(name(f), name(g())); }
  }
}
new Pattern();
new Pattern({ g: () => () => 9 }, 1, 2);

class Leaves extends Base {
  constructor(stop: boolean, f = () => this) {
    super(1);
    if (stop) return;
    console.log(f() === this);
  }
}
new Leaves(false);
console.log(new Leaves(true).n);

class Target extends Base {
  constructor(f = () => new.target.name) {
    const before = () => new.target.name;
    console.log(f(), before());
    try { super(-1); } catch { super(1); }
    const after = () => new.target.name;
    console.log(f(), before(), after());
  }
}
class Below extends Target {}
new Target();
new Below();
class Again extends Base {
  constructor() {
    super(2);
    const after = () => new.target.name;
    try { super(3); } catch (e) { console.log((e as Error).name, after()); }
  }
}
new Again();

// More than one parameter: patterns, defaults that use the ones before, and arrow functions that capture them next to `this`
let order: string[] = [];
const note = <T>(s: string, v: T): T => { order.push(s); return v; };
class Several extends Base {
  own = note("field", 1);
  constructor({ a, b: [b, c = note("c", 3)] }: { a: number; b: [number, number?] }, k = note("k", a + b), f = () => [this.n, this.own, a, b, c, k].join(), [g = () => f() + "/" + k + this.own]: (() => string)[] = [], ...rest: number[]) {
    console.log(name(f), name(g), rest.join());
    a++; k = 100;
    super(a);
    console.log(name(f), name(g), order.join());
    c = 0;
    console.log(f(), g());
  }
}
new Several({ a: 1, b: [2] });
order = [];
new Several({ a: 5, b: [6, 7] }, 8, undefined, undefined, 9, 10);
class Tried extends Base {
  own = 1;
  constructor({ a }: { a: number }, [b] = [a * 2], f = (x = b) => () => [this.n, this.own, a, b, x].join()) {
    const inner = f(), late = f(-1);
    console.log(name(inner));
    try { super(-a); } catch { b = 50; super(a); }
    console.log(inner(), late(), f()());
  }
}
new Tried({ a: 1 });
new Tried({ a: 2 }, [3]);
export {};
