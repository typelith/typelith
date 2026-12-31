// A field narrowed to a literal by an assignment and changed by a call: the value leaves through an inferred result or type argument.
type S = "idle" | "busy";
function id<T>(x: T): T { return x; }
function pair<A, B>(a: A, b: B): { a: A; b: B } { return { a, b }; }
class Box<T> { value: T; constructor(value: T) { this.value = value; } get(): T { return this.value; } }
class C {
  s: S = "idle";
  on: boolean | null = null;
  n: 0 | 1 = 0;
  go(): void { this.s = "busy"; this.on = true; this.n = 1; }
  plain() { this.s = "idle"; this.go(); return this.s; }
  again() { return this.plain(); }
  arrow() { this.s = "idle"; this.go(); const f = () => this.plain(); return f(); }
  either(x: boolean) { this.s = "idle"; this.go(); return x ? this.s : "none"; }
  nothing() { this.on = null; this.go(); return this.on; }
  number() { this.n = 0; this.go(); return this.n; }
  record() { this.s = "idle"; this.go(); return { s: this.s, n: 1 }; }
  async later() { this.s = "idle"; this.go(); return this.s; }
  get state() { this.s = "idle"; this.go(); return this.s; }
  argument(): string { this.s = "idle"; this.go(); return id(this.s); }
  nested() { this.s = "idle"; this.go(); return id(id(this.s)); }
  two() { this.s = "idle"; this.n = 0; this.go(); return pair(this.s, this.n); }
  box() { this.s = "idle"; this.go(); return new Box(this.s).get(); }
  list() { this.s = "idle"; this.go(); return [this.s].map((v) => v + "!").join(); }
  callback() { this.s = "idle"; this.go(); return run(this.s, (v) => v); }
}
function run<T>(x: T, f: (x: T) => T): T { return f(x); }
const c = (): C => new C();
console.log(c().plain(), c().again(), c().arrow(), c().either(true), c().either(false));
console.log(c().nothing(), c().number(), JSON.stringify(c().record()), c().state);
console.log(c().argument(), c().nested(), JSON.stringify(c().two()), c().box(), c().list(), c().callback());
const kept = c().plain(), fn = (x: C) => x.plain(), g: (x: C) => string = fn;
console.log(kept, kept === ("busy" as string), fn(c()), g(c()));
console.log(c()?.plain(), await c().later());
let state = c().plain();
state = c().plain();
console.log(state);
