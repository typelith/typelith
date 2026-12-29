// @deviation: #28 — Reflect is limited: get / apply results are checked against the required type argument (a mismatch throws TypeError; V8JS returns the value), Reflect.set cannot add a key to a class instance (an object literal takes it) and checks the value against the field's type (TypeError; V8JS adds / writes and returns true), and with a non-constant key a class getter or method that is not @reflect throws TypeError (V8JS calls it) and only arrays, dictionaries and @reflect members are written
class P {
  x = 1;
  get g(): number { return this.x * 10; }
  get ro(): number { return 0; }
}
function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}
const p: unknown = new P();
const lit: unknown = { a: 1 };
const add: unknown = (a: number, b: number): number => a + b;
tryIt("wrong type", () => Reflect.get<string>(lit, "a"));
tryIt("missing as number", () => Reflect.get<number>(lit, "zzz"));
tryIt("apply wrong result", () => Reflect.apply<string>(add, undefined, [1, 2]));
tryIt("set bad type", () => Reflect.set(p, "x", "bad"));
tryIt("set new key on class", () => Reflect.set(p, "fresh", 1));
tryIt("set new key on literal", () => Reflect.set(lit, "fresh", 1));
tryIt("set getter-only", () => Reflect.set(p, "ro", 1));
for (const k of ["g", "x"]) tryIt("computed get " + k, () => Reflect.get<unknown>(p, k));
const key = "x";
let k2 = "";
k2 += key;
tryIt("computed set", () => Reflect.set(p, k2, 2));
