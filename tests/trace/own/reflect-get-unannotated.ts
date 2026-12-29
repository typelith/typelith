// @deviation: #28 — A computed-key read of a getter or a method is only for @reflect members; without it lith throws TypeError, V8JS reads them.
class A {
  get v(): number { return 7; }
  get 0(): string { return "zero"; }
  m(): number { return 1; }
}
const a = new A();
const keys = ["v", String(0), "m"];
for (const k of keys) {
  try { console.log(typeof Reflect.get<unknown>(a, k)); } catch (e) { console.log((e as Error).name); }
}
