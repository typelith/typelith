// @deviation: #28 — A computed-key Reflect read or write of an accessor needs @reflect (lith:reflect) also when it has both a getter and a setter, is an `accessor` field or is set-only, instance or static; without it lith throws TypeError, V8JS reads and writes them.
class Cell {
  #v = 1;
  get v(): number { return this.#v; }
  set v(x: number) { this.#v = x; }
  accessor auto = 10;
  set sink(x: number) { this.#v = x; }
  static get s(): number { return 5; }
  static set s(x: number) { void x; }
  peek(): number { return this.#v; }
}
function tryIt(label: string, f: () => unknown): void {
  try { console.log(label, f()); } catch (e) { console.log(label, "threw", (e as Error).name); }
}
const keys = ["v", "auto", "sink", "s", "peek"];
const key = (i: number): string => keys[i] as string;
const c = new Cell();
const C: unknown = Cell;
for (let i = 0; i < 3; i++) {
  tryIt("get " + key(i), () => Reflect.get<unknown>(c, key(i)));
  tryIt("set " + key(i), () => Reflect.set(c, key(i), 3));
}
tryIt("get static", () => Reflect.get<unknown>(C, key(3)));
tryIt("set static", () => Reflect.set(C, key(3), 3));
tryIt("get peek", () => typeof Reflect.get<unknown>(c, key(4)));
console.log(c.v, c.auto, c.peek());
