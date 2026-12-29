// @deviation: #28 — `Reflect.get(o, key) as T` / `Reflect.apply(...) as T` check the result against T like `Reflect.get<T>` (a mismatch throws TypeError; V8JS returns the value, `as` does nothing there)
function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}
const lit: object = { a: 1 };
const add: Function = (a: number, b: number): number => a + b;
tryIt("wrong type", () => Reflect.get(lit, "a") as string);
tryIt("missing as number", () => Reflect.get(lit, "zzz") as number);
tryIt("missing as number | undefined", () => Reflect.get(lit, "zzz") as number | undefined);
tryIt("apply wrong result", () => Reflect.apply(add, undefined, [1, 2]) as string);
tryIt("apply right result", () => Reflect.apply(add, undefined, [1, 2]) as number);
