// @deviation: #1 — `u(1n) as Set<…> / object` throws TypeError at the cast with lith's message; V8 fails later, inside the call, with its own message.
// number | bigint companion of own/bigint-unions: a bigint taken through `unknown` and asserted to a non-bigint type.
function t(name: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(name, typeof v === "bigint" ? (v as bigint).toString() + "n" : String(v));
  } catch (e) {
    const err = e as Error;
    console.log(name, "THROW", err.name, err.message);
  }
}
const P = 18446744073709551616n;
function u(x: unknown): unknown { return x; }
t("set-iter", () => new Set(u(1n) as Iterable<unknown>).size);
t("reflect-has", () => Reflect.has(u(1n) as object, "x"));
t("obj-keys", () => Object.keys(u(1n) as object).length);
t("obj-entries", () => Object.entries(u(P) as object).length);
t("spread-obj", () => Object.keys({ ...(u(1n) as object) }).length);
t("in-op", () => "x" in (u(1n) as object));
