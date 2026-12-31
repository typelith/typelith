// `this` in arrow functions that are made in a finally block, in a loop around super(), and before super() to be called after it.
class Base {
  n: number;
  constructor(n: number) { if (n < 0) throw new Error("bad " + n); this.n = n; }
}
const name = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).name; } };

class Finally extends Base {
  own = 1;
  constructor(n: number) {
    let inside = (): number => 0;
    try { super(n); } finally {
      inside = () => this.own + this.n;
      console.log("finally", name(inside));
    }
    this.own = 10;
    console.log("after", inside());
  }
}
new Finally(2);
console.log(name(() => new Finally(-2)));

class Nested extends Base {
  constructor(n: number) {
    const all: (() => number)[] = [];
    try {
      try { super(n); } finally { all.push(() => this.n); console.log("inner", name(all[0]!)); }
    } catch {
      super(-n);
    } finally { all.push(() => this.n * 2); }
    console.log(all.map((f) => f()).join());
  }
}
new Nested(3);
new Nested(-4);

class Loop extends Base {
  turns: string[] = [];
  constructor(from: number) {
    const made: (() => unknown)[] = [];
    let turn = from;
    for (;; turn++) {
      const at = turn;
      made.push(() => at + ":" + this.n);
      try { super(turn); break; } catch { console.log(turn, made.map(name).join()); }
    }
    for (let i = 0; i < 2; i++) made.push(() => i + "=" + this.turns.length);
    this.turns.push("done");
    console.log(made.map((f) => f()).join(" "));
  }
}
new Loop(-2);
new Loop(5);

class While extends Base {
  constructor(n: number) {
    let again = true, get = (): unknown => undefined;
    while (again) { again = false; super(n); get = () => this; }
    const self = () => this;
    console.log(get() === self());
  }
}
new While(1);

// Made before super(), called after it: through a variable, a method of an object, and one arrow function inside another
class Before extends Base {
  late = "late";
  constructor(n: number) {
    const direct = (): string => this.late + this.n;
    const held = { get: (): string => direct() + "!" };
    const twice = () => () => [direct(), this.late].join("/");
    const inner = twice();
    console.log(name(direct), name(held.get), name(inner));
    super(n);
    console.log(direct(), held.get(), inner(), twice()());
    this.late = "changed";
    console.log(direct(), held.get(), inner());
  }
}
new Before(6);
class Below extends Before { override late = "below"; get = (): string => this.late; }
console.log(new Below(7).get());
export {};
