// A field that is narrowed by an assignment and then changed by a call: a literal takes the value that is there.
type State = "idle" | "busy";
class C {
  s: State = "idle";
  n: 1 | 2 = 1;
  on: true | false = false;
  who: string | null = null;
  go(): void { this.s = "busy"; this.n = 2; this.on = true; this.who = "w"; }
  reset(): void { this.s = "idle"; this.n = 1; this.on = false; this.who = null; this.go(); }
  direct(): string { this.s = "idle"; this.go(); return JSON.stringify({ a: this.s }); }
  several(): string { this.s = "idle"; this.n = 1; this.on = false; this.who = null; this.go(); return JSON.stringify({ a: this.s, n: this.n, on: this.on, who: this.who }); }
  constant(): string { this.s = "idle"; this.n = 1; this.go(); const o = { a: this.s, n: this.n }; return JSON.stringify(o) + o.a.length + o.n; }
  nested(): string { this.s = "idle"; this.go(); return JSON.stringify({ a: { b: [this.s, "x"] } }); }
  array(): string { this.s = "idle"; this.go(); const a = [this.s]; return JSON.stringify(a) + a[0]?.length; }
  either(c: boolean): string { this.s = "idle"; this.n = 1; this.go(); return JSON.stringify(c ? { a: this.s, n: this.n } : null); }
  spread(): string { this.s = "idle"; this.go(); return JSON.stringify({ z: 1, ...{ a: this.s } }); }
  getter(): string { this.s = "idle"; this.go(); const o = { a: this.s, get b(): number { return 1; } }; return o.a + o.b; }
  taken(): string { this.s = "idle"; this.go(); const [x, y] = [this.s, 1]; return `${x} ${y}`; }
  checked(): string { this.s = "idle"; this.go(); return JSON.stringify({ a: this.s } satisfies { a: State }); }
}
const c = new C();
console.log(c.direct(), c.several());
console.log(c.constant(), c.nested(), c.array());
console.log(c.either(true), c.either(false), c.spread(), c.getter(), c.taken(), c.checked());
