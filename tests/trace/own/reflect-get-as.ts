// `Reflect.get(o, key) as T` / `Reflect.apply(f, self, args) as T`: the spelling that type-checks both with Typelith's lib
// (TSS1063 takes the assertion as the explicit result type) and with TypeScript's (whose `get` has two type parameters, so
// `Reflect.get<T>` is TS2558 there; packages/compiler-frontend/test/reflect-portable.test.mjs). The receivers are `object`
// and the callee a `Function`, as TypeScript's lib requires.
type Value = string | number | null;

class Point {
  x = 3;
  get double(): number { return this.x * 2; }
}
function read(obj: object, key: string): Value {
  return Reflect.get(obj, key) as Value;
}
function readMaybe(obj: object, key: string): Value | undefined {
  return (Reflect.get(obj, key)) as Value | undefined;
}

const row: object = { id: 1, name: "a", note: null };
for (const k of ["id", "name", "note"]) console.log(k, read(row, k));
console.log("missing", readMaybe(row, "zzz"));
const p: object = new Point();
console.log("field", Reflect.get(p, "x") as number, "getter", Reflect.get(p, "double") as number);
const list: object = [10, 20];
console.log("length", Reflect.get(list, "length") as number, "index", Reflect.get(list, 1) as number);
const dict: Record<string, number> = { a: 1 };
dict["b"] = 2;
let key = "";
key += "b";
console.log("dict", read(dict, key));
const add: Function = (a: number, b: number): number => a + b;
console.log("apply", Reflect.apply(add, undefined, [1, 2]) as number);
console.log("typed", Reflect.get(row, "name") as string === "a");
