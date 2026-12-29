// Limited Reflect (get<T> / apply<T> with a required result type; set / has / ownKeys).
class P {
  x = 1;
  name = "p";
  get g(): number { return this.x * 10; }
  set g(v: number) { this.x = v; }
  m(): number { return this.x; }
}
function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}
const p: unknown = new P();
const lit: unknown = { a: 1, b: "two", nested: { c: [1, 2] } };
const json: unknown = JSON.parse('{"k":"v","n":3}');
const arr: unknown = [10, 20, 30];
const fn: unknown = function named(a: number, b: number): number { return a + b; };

// get with constant keys
tryIt("p.x", () => Reflect.get<number>(p, "x"));
tryIt("p.g", () => Reflect.get<number>(p, "g"));
tryIt("lit.b", () => Reflect.get<string>(lit, "b"));
tryIt("lit.nested.c", () => Reflect.get<number[]>(Reflect.get<unknown>(lit, "nested"), "c").length);
tryIt("lit.missing", () => Reflect.get<number | undefined>(lit, "missing"));
tryIt("json.k", () => Reflect.get<string>(json, "k"));
tryIt("arr.length", () => Reflect.get<number>(arr, "length"));
tryIt("arr[1]", () => Reflect.get<number>(arr, 1));
tryIt("arr[9]", () => Reflect.get<number | undefined>(arr, 9));
tryIt("fn.name", () => Reflect.get<string>(fn, "name"));
tryIt("fn.length", () => Reflect.get<number>(fn, "length"));
tryIt("map.size", () => Reflect.get<number>(new Map([[1, 2]]), "size"));
tryIt("primitive", () => Reflect.get<number>("str", "length"));
tryIt("null", () => Reflect.get<unknown>(null, "x"));

// get with computed keys: own data properties
for (const k of ["x", "name", "zz"]) tryIt("p[" + k + "]", () => Reflect.get<unknown>(p, k));
for (const k of Object.keys(lit as object)) tryIt("lit[" + k + "]", () => JSON.stringify(Reflect.get<unknown>(lit, k)));
const idx = 2;
tryIt("arr[idx]", () => Reflect.get<number>(arr, idx));

// set
tryIt("set p.x", () => [Reflect.set(p, "x", 5), (p as P).x]);
tryIt("set p.g", () => [Reflect.set(p, "g", 7), (p as P).x]);
tryIt("set json.k", () => [Reflect.set(json, "k", "w"), Reflect.get<string>(json, "k")]);
tryIt("set json.add", () => [Reflect.set(json, "added", true), JSON.stringify(json)]);
tryIt("set arr[0]", () => [Reflect.set(arr, 0, 11), JSON.stringify(arr)]);
tryIt("set arr[3]", () => [Reflect.set(arr, 3, 40), JSON.stringify(arr)]);
tryIt("set arr.length", () => [Reflect.set(arr, "length", 2), JSON.stringify(arr)]);
tryIt("set fn.name", () => Reflect.set(fn, "name", "x"));
const key = "k";
tryIt("set json[key]", () => [Reflect.set(json, key, "z"), Reflect.get<string>(json, key)]);
tryIt("set primitive", () => Reflect.set(5, "x", 1));

// has / ownKeys
tryIt("has", () => [Reflect.has(p, "x"), Reflect.has(lit, "a"), Reflect.has(lit, "q"), Reflect.has(arr, "length"), Reflect.has(arr, 0), Reflect.has(fn, "name")]);
tryIt("has primitive", () => Reflect.has(1, "x"));
tryIt("ownKeys", () => [Reflect.ownKeys(p).join(","), Reflect.ownKeys(lit).join(","), Reflect.ownKeys(arr).join(","), Reflect.ownKeys(json).join(",")]);

// apply
const add: unknown = (a: number, b: number): number => a + b;
tryIt("apply", () => Reflect.apply<number>(add, undefined, [2, 3]));
tryIt("apply non-fn", () => Reflect.apply<number>(42, undefined, []));
