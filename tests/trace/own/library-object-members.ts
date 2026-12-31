// A function of a library object is one function, however the object is reached
function show(name: string, f: () => unknown): void {
  let got: string;
  try { got = String(f()); } catch (e) { got = e instanceof TypeError ? "TypeError" : String(e); }
  console.log(name, got);
}
interface Other { max(...x: number[]): number; PI: number; floor(x: number): number }
const through = <T>(x: T): T => { calls++; return x; };
let calls = 0;
const math: Math = through(Math), json: JSON = through(JSON), atomics: typeof Atomics = through(Atomics), now = through(Temporal.Now);
const any = math as unknown;
show("same", () => [math.max === Math.max, math.max === math.max, json.stringify === JSON.stringify, atomics.add === Atomics.add, now.instant === Temporal.Now.instant]);
show("same through another type", () => [(any as { max: unknown }).max === Math.max, (any as { floor: unknown }).floor === Math.floor, (json as unknown as { parse: unknown }).parse === JSON.parse]);
show("name", () => (any as { max: Function }).max.name + " " + math.atan2.length);
show("constants", () => [math.PI === Math.PI, (any as { E: unknown }).E === Math.E, (any as Other).PI]);
show("call", () => [math.max(1, 5, 3), math.atan2(0, 1), (any as Other).max(4, 2), (any as Other).floor(-1.5), json.stringify({ a: [1, "x"] })]);
show("spread", () => { const xs = [1, 8, 2]; return [math.max(...xs), (any as Other).max(...xs, 9), math.max()]; });
show("optional", () => [(any as Partial<Other>).max?.(3, 4), (any as { maximum?: (x: number) => number }).maximum?.(3)]);
show("detached", () => { const f = (any as { min: (this: void, ...x: number[]) => number }).min; return f(3, 2); });
show("in", () => ["max" in math, "PI" in math, "toString" in math, "maximum" in math, "add" in atomics]);
show("own", () => [Object.hasOwn(math, "max"), Object.hasOwn(math, "PI"), Object.hasOwn(math, "maximum"), Object.hasOwn(json, "parse"), Object.hasOwn(atomics, "add")]);
show("keys", () => [Object.keys(math).length, JSON.stringify(math), JSON.stringify({ ...math })]);
show("text", () => [math, json, atomics, now].map(String).join());
show("missing", () => (any as { maximum: unknown }).maximum);
show("missing call", () => (any as { maximum(): number }).maximum());
show("write constant", () => { (any as { PI: number }).PI = 3; return Math.PI; });
show("callback", () => [4, 9].map((x) => math.sqrt(x)).join());
show("object", () => [json.parse("[1,2]"), typeof math, calls]);
const list = [1, 2, 3] as unknown as { join: (this: unknown, by?: string) => string; push: unknown };
show("join", () => [list.join === [4].join, list.join.call([7, 8], "-"), list.join.name, list.join.length, list.push === ([4] as number[]).push]);
