// A super(...) that threw leaves no `this`. The next one constructs a new object, on which nothing was done (ECMA-262 SuperCall).
class Leaf { n: number; constructor(n: number) { this.n = n; } }
const kept: (() => string)[] = [], objects: Base[] = [];

class Base {
  a: Leaf;
  b: Leaf | undefined;
  c = new Leaf(100);
  #hidden = 0;
  constructor(n: number) {
    console.log("base", n, this.b?.n, this.c.n, this.#hidden, this.constructor.name);
    this.a = new Leaf(n);
    this.b = new Leaf(n + 1);
    this.c = new Leaf(n + 2);
    this.#hidden = n;
    objects.push(this);
    kept.push(() => [this.a.n, this.b!.n, this.c.n, this.#hidden].join(","));
    if (n < 0) throw new Error("bad " + n);
  }
  hidden(): number { return this.#hidden; }
}

class Retry extends Base {
  own = new Leaf(7);
  late: Leaf | undefined;
  constructor(n: number) {
    try {
      super(n);
    } catch (e) {
      console.log((e as Error).message);
      super(n + 10);
    }
    console.log("retry", this.a.n, this.own.n, this.late?.n);
    this.late = new Leaf(n);
  }
}
class Below extends Retry {
  extra = [this.a.n];
  constructor(n: number) {
    super(n);
    this.extra.push(this.late!.n);
  }
  override hidden(): number { return super.hidden() * 2; }
}

function show(o: Retry): void {
  console.log(o instanceof Below, o.constructor.name, Object.keys(o).join(), o.a.n, o.b!.n, o.c.n, o.hidden(), o.own.n, o.late!.n);
}
for (const n of [3, -1]) {
  const from = objects.length, r = new Retry(n), b = new Below(n);
  show(r);
  show(b);
  console.log(b.extra.join(), objects.length - from, objects.indexOf(r, from) - from, objects.indexOf(b, from) - from);
}
// The objects of the failed attempts live on, and keep what they had.
console.log(kept.map(f => f()).join(" "), new Set(objects).size);

// In a loop, with the attempts that threw frozen or changed in between.
class Loop extends Base {
  turns = 0;
  constructor(from: number) {
    let i = from;
    for (;;) {
      try { super(i); break; } catch { Object.freeze(objects.at(-1)); i++; }
    }
    this.turns = i - from;
  }
}
const l = new Loop(-3);
console.log(l.turns, l.a.n, l.hidden(), Object.isFrozen(l), Object.isFrozen(objects.at(-2)));

// A second super(...) after one that did not throw, in a class below: also that object is of the class that `new` named.
class Twice extends Base {
  constructor() { super(1); try { super(2); } catch (e) { console.log((e as Error).name, this.a.n); } }
}
class BelowTwice extends Twice { z = 1; }
const t = new BelowTwice();
console.log(t.a.n, t.z, objects.at(-1) instanceof BelowTwice, objects.at(-1) === t, objects.at(-2) === t, objects.at(-1)!.a.n);

// Every attempt throws, and finally sees it.
class Never extends Base {
  constructor() {
    try { try { super(-5); } catch { super(-6); } } finally { console.log("finally"); }
  }
}
try { new Never(); } catch (e) { console.log((e as Error).message, kept.at(-2)!(), kept.at(-1)!()); }
export {};
