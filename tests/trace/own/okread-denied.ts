// @deviation: #28 — Computed class member access requires @reflect for getter/setter calls and method values.
class Base {
  get doubled(): number { return 4; }
  get pair(): number { return 2; }
  set pair(v: number) { console.log("unexpected", v); }
  accessor cell = 3;
  method(): number { return 1; }
  static get doubled(): number { return 10; }
  static get pair(): number { return 5; }
  static set pair(v: number) { console.log("unexpected", v); }
  static accessor cell = 6;
  static method(): number { return 1; }
}
class Child extends Base {}
function attempt(f: () => unknown): unknown {
  try { return f(); } catch (e) { return (e as Error).name; }
}
function probe(o: Record<string, unknown>, k: string): void {
  console.log(k, attempt(() => o[k]), attempt(() => o?.[k]), attempt(() => Reflect.get<unknown>(o, k)));
  if (k === "pair" || k === "cell") {
    console.log(attempt(() => o[k] = 9), attempt(() => Reflect.set(o, k, 9)));
  }
}
function run(target: object): void {
  for (const k of ["doubled", "pair", "cell", "method"]) probe(target as Record<string, unknown>, k);
}
run(new Base());
run(new Child());
run(Base);
run(Child);
