// BigInt with number | bigint unions: comparisons, unary - / ~ and ++ / -- dispatch at run time; structuredClone,
// collections, reflection and other places that classify primitives; generics, casts and narrowing.
const P = 18446744073709551616n;
function t(name: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(name, typeof v === "bigint" ? (v as bigint).toString() + "n" : String(v));
  } catch (e) {
    const err = e as Error;
    console.log(name, "THROW", err.name, err.message);
  }
}
function pick(c: boolean): number | bigint { return c ? 5n : 7; }
function gadd<T extends bigint>(a: T, b: T): bigint { return a + b; }
function gid<T>(x: T): T { return x; }
class Box<T> { v: T; constructor(v: T) { this.v = v; } }
const lit: 5n = 5n;
t("union-lt-big", () => pick(true) < 6);
t("union-lt-num", () => pick(false) < 6);
t("union-gt-union", () => pick(true) > pick(false));
t("union-neg", () => { const v = pick(true); return -v; });
t("union-neg-num", () => { const v = pick(false); return -v; });
t("union-not", () => { const v = pick(true); return ~v; });
t("union-inc", () => { let v = pick(true); v++; return v; });
t("union-inc-num", () => { let v = pick(false); v++; return v; });
t("union-dec-pre", () => { let v = pick(true); return --v; });
t("generic", () => gadd(3n, P));
t("gid", () => gid(P) + 1n);
t("gbox", () => new Box<bigint>(P).v * 2n);
t("gbox-unk", () => String(new Box<unknown>(P).v));
t("literal-type", () => lit + 1n);
t("big+str", () => (P as bigint) + "x");
t("str+big", () => "x" + (P as bigint));
t("postfix-val", () => { let x = P - 1n; const y = x++; return String(y) + "/" + String(x); });
t("field-inc", () => { const o = { v: P - 1n }; o.v++; o.v += 1n; return o.v; });
t("arr-inc", () => { const a = [P - 1n, 0n]; a[0]!++; a[1]! -= 1n; return a.join(","); });
t("unk-cast-ok", () => ((P as unknown) as bigint) + 1n);
t("typeof-narrow", () => { const u: unknown = P; if (typeof u === "bigint") return u * 2n; return 0n; });
t("typeof-narrow-union", () => { const u: string | bigint = gid<string | bigint>(-P); if (typeof u === "string") return u.length; return u - 1n; });
t("opt", () => { const o: { v?: bigint } = {}; return (o.v ?? P) + 1n; });
t("opt2", () => { const o: { v?: bigint } = { v: 0n }; return o.v === undefined ? "u" : o.v; });
t("number-of-union", () => Number(pick(true)));
t("isfinite", () => Number.isInteger(Number(P)));
t("max", () => [P, 3n, -P].reduce((a, b) => (a > b ? a : b)));
t("bigint-arr-sort-default", () => [10n, 9n, 1n, P].sort().join(","));
t("join", () => [1n, -2n].join("|"));
t("obj-keys", () => Object.keys({ a: 1n }).join(","));
t("obj-val", () => Object.values({ a: 1n, b: P })[1]);
t("spread", () => Math.max(...[1, 2]));
t("eq-mixed-union", () => pick(true) === 5n);
t("eq-mixed-union2", () => pick(false) === 7);
t("eq-mixed-union3", () => (pick(true) as unknown) === (5 as unknown));
t("switch-union", () => { const v = pick(true); switch (v) { case 5: return "num5"; case 5n: return "big5"; default: return "none"; } });
t("ternary-heap", () => (P > 0n ? P * 2n : -P).toString(16));
t("bool-heap", () => (P * P ? "t" : "f"));
t("while", () => { let x = P * P; let n = 0; while (x) { x >>= 7n; n++; } return n; });
t("asIntN-boxed", () => BigInt.asIntN(64, gid<unknown>(P * 3n - 1n) as bigint));
t("err-in-fn", () => { function f(x: bigint): bigint { return 10n / x; } try { return f(0n); } catch (e) { return f(P) + 7n; } });
t("finally", () => { let r = 0n; try { r = P; throw new Error("x"); } catch (e) { r = r * 2n; } finally { r = r + 1n; } return r; });
t("closure-mut", () => { let c = P; const inc = () => { c = c * 2n; }; inc(); inc(); return c; });
t("default-param", () => { function f(x: bigint = P * 2n): bigint { return x; } return f() + f(1n); });
t("rest", () => { function f(...xs: bigint[]): bigint { let s = 0n; for (const x of xs) s += x; return s; } return f(P, P, 1n); });
t("tuple", () => { const tp: [bigint, string] = [P, "a"]; return tp[0] + 1n; });
t("destr", () => { const [a, b] = [P, -P]; return a + b; });
t("json-nested", () => JSON.stringify([1, { a: 2n }]));
t("json-replacer", () => JSON.stringify({ a: 2n }, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
t("console", () => { console.log(P, -1n, [0n, P * P], { k: -P }, new Map<bigint, bigint>([[1n, P]]), new Set<bigint>([P])); return ""; });
t("structuredClone", () => structuredClone(P * 3n));
const P2 = 18446744073709551616n;
function u(x: unknown): unknown { return x; }
t("clone-small", () => structuredClone(u(5n)));
t("clone-heap", () => structuredClone(u(P2 * 3n)));
t("clone-nested", () => (structuredClone({ a: 1n, b: [P2] }) as { a: bigint; b: bigint[] }).b[0]! + 1n);
t("map-entry", () => new Map(u([1n]) as [unknown, unknown][]).size);
