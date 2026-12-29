// Object.isFrozen says whether the writes of an object are off; each answer is followed by the write it promises.
export {};
const attempt = (name: string, o: unknown, write: () => void): void => {
  let result = "written";
  try { write(); } catch (e) { result = e instanceof TypeError ? "TypeError" : "?"; }
  console.log(name, Object.isFrozen(o), result);
};
const both = <T extends object>(name: string, o: T, write: (o: T) => void): void => {
  attempt(name, o, () => write(o));
  Object.freeze<object>(o);
  attempt(name + " frozen", o, () => write(o));
};
class P { x = 1; get y(): number { return this.x; } set y(v: number) { this.x = v; } }
class Q extends P { z = "a"; }
class S { static n = 1; }
both("literal", { a: 1 }, (o) => { o.a++; });
both("new key", { a: 1 } as { a: number; b?: string }, (o) => { o.b = "b"; });
both("class", new P(), (o) => { o.x = 2; });
both("setter", new Q(), (o) => { o.y = 2; });
both("derived", new Q(), (o) => { o.z = "b"; });
both("numbers", [1, 2], (o) => { o[0] = 5; });
both("push", ["a"], (o) => { o.push("b"); });
both("sort", [2, 1], (o) => { o.sort(); });
both("length", [2, 1], (o) => { o.length = 0; });
both("empty array", [] as number[], (o) => { o.push(1); });
both("tuple", [1, "a"] as [number, string], (o) => { o[1] = "b"; });
both("dictionary", { a: 1 } as Record<string, number>, (o) => { o["b"] = 1; });
both("delete", { a: 1 } as Record<string, number>, (o) => { delete o["a"]; });
both("empty", {} as Record<string, number>, (o) => { o["b"] = 1; });
both("static", S, (o) => { o.n = 2; });
both("map", new Map([[1, 1]]), (o) => { o.set(2, 2); });
both("set", new Set([1]), (o) => { o.add(2); });
both("error", new Error("m"), (o) => { o.message = "n"; });
both("empty typed array", new Uint8Array(0), () => {});

// a primitive has nothing to write; freezing is shallow, and a copy is not frozen
console.log([1, "s", true, null, undefined, 1n].map((v) => Object.isFrozen(v)));
const outer = Object.freeze({ inner: { n: 1 }, list: [1] });
console.log(Object.isFrozen(outer), Object.isFrozen(outer.inner), Object.isFrozen(outer.list));
console.log(Object.isFrozen({ ...outer }), Object.isFrozen(structuredClone(outer)), Object.isFrozen(Object.freeze([1]).slice()));
const f = (): number => 1;
console.log(Object.isFrozen(P), Object.isFrozen(f), Object.isFrozen(Object.freeze(f)), f());
const bytes = new Uint8Array(1);
attempt("freeze a typed array", bytes, () => { Object.freeze<object>(bytes); });
attempt("typed array", bytes, () => { bytes[0] = 1; });

// Object.freeze leaves #private fields writable, whatever their type and wherever they are declared; the public ones are not.
const run = (name: string, f: () => unknown): void => {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof Error ? e.name : "?"); }
};
class Base {
  static #made = 0;
  static made(): number { return ++Base.#made; }
  #n = 1;
  #on = false;
  #text = "a";
  #maybe: string | undefined;
  #list: number[] = [];
  open = 1;
  private soft = 1;
  bump(): string {
    this.#n += 1.5;
    this.#on = !this.#on;
    this.#text += "b";
    this.#maybe = this.#maybe === undefined ? "set" : undefined;
    this.#list = [...this.#list, this.#n];
    return [this.#n, this.#on, this.#text, this.#maybe, this.#list.join("+")].join();
  }
  get value(): number { return this.#n; }
  set value(v: number) { this.#n = v; }
  widen(): number { return ++this.open; }
  soften(): number { return ++this.soft; }
}
class Derived extends Base {
  #n = 10;
  extra = "x";
  own(): number { return ++this.#n; }
  rename(): string { this.extra += "y"; return this.extra; }
}
class Early {
  #late = 0;
  constructor() { Object.freeze<object>(this); this.#late = 7; }
  late(): number { return this.#late; }
}
const frozen = <T extends object>(o: T): T => { Object.freeze<object>(o); return o; };
const shared = frozen(new Derived());
for (const [name, o] of [["base", frozen(new Base())], ["derived", shared]] as [string, Base][]) {
  run(name, () => o.bump());
  run(name + " again", () => o.bump());
  run(name + " setter", () => { o.value = 4; return o.value; });
  run(name + " public", () => o.widen());
  run(name + " ts private", () => o.soften());
}
run("own", () => shared.own());
run("own public", () => shared.rename());
run("inherited public", () => { shared.open = 3; return shared.open; });
run("in the constructor", () => new Early().late());
Object.freeze(Base);
run("static", () => Base.made() + Base.made());
const date = frozen(new Date(0));
run("date", () => date.setTime(5));
console.log(date.getTime(), Object.isFrozen(date), Object.isFrozen(shared), shared.open, shared.extra);
// instances that never change after the start of the program are still ordinary objects
const constants = [new Base(), new Base()] as const;
console.log(constants.map((c) => Object.isFrozen(c)), constants[0].bump(), constants[1].bump());

// Every method that changes an array, on a frozen one: what throws, what has nothing to write, and that the array stays the same.
const show = (name: string, make: () => number[], f: (a: number[]) => unknown): void => {
  const a = make();
  Object.freeze(a);
  let r: string;
  try { r = JSON.stringify(f(a)) ?? "undefined"; } catch (e) { r = e instanceof Error ? e.name : "?"; }
  console.log(name, r, JSON.stringify(a));
};
const none: number[] = [];
for (const [size, make] of [["0", () => []], ["1", () => [1]], ["3", () => [3, 1, 2]]] as [string, () => number[]][]) {
  const t = (name: string, f: (a: number[]) => unknown): void => show(name + size, make, f);
  t("push", (a) => a.push(9));
  t("push two", (a) => a.push(8, 9));
  t("push none", (a) => a.push(...none));
  t("push()", (a) => a.push());
  t("pop", (a) => a.pop());
  t("shift", (a) => a.shift());
  t("unshift", (a) => a.unshift(9));
  t("unshift()", (a) => a.unshift());
  t("splice()", (a) => a.splice(0, 0));
  t("splice all", (a) => a.splice(0));
  t("splice del", (a) => a.splice(0, 1));
  t("splice ins", (a) => a.splice(0, 0, 7));
  t("splice swap", (a) => a.splice(0, 1, 7));
  t("splice end", (a) => a.splice(9, 1));
  t("sort", (a) => a.sort());
  t("sort cmp", (a) => a.sort((x, y) => x - y));
  t("reverse", (a) => a.reverse());
  t("fill", (a) => a.fill(0));
  t("fill none", (a) => a.fill(0, 5));
  t("copyWithin", (a) => a.copyWithin(0, 1));
  t("copyWithin none", (a) => a.copyWithin(0, 9));
  t("length same", (a) => { a.length = a.length; return "ok"; });
  t("length 0", (a) => { a.length = 0; return "ok"; });
  t("length 5", (a) => { a.length = 5; return "ok"; });
}
const words = Object.freeze<object>(["b", "a"]) as string[];
for (const f of [() => words.pop(), () => words.shift(), () => words.unshift("z"), () => words.splice(0, 1), () => words.sort(), () => words.reverse(),
  () => words.fill("c"), () => words.copyWithin(0, 1), () => { words.length = 1; }]) {
  try { console.log(f()); } catch (e) { console.log(e instanceof TypeError, words.join()); }
}
const live = [1, 2];
try { live.length = -1; } catch (e) { console.log(e instanceof RangeError, live.pop(), live.unshift(), live.push(), live.splice(0, 0), live); }
