// static evaluation audit: literal-typed getters, writes through aliases of as const, readonly fields, narrowing invalidation, unused expressions still evaluated
let log: string[] = [];
function flush(label: string): void { console.log(label + " [" + log.join(",") + "]"); log = []; }
function t(label: string, f: () => string): void { let r: string; try { r = f(); } catch (e) { r = "!" + (e instanceof Error ? e.name : "throw"); } console.log(label + " " + r); }
class G {
  n: number = 0;
  get lit(): "a" { log.push("get lit"); return "a"; }
  get one(): 1 { log.push("get one"); return 1; }
  get yes(): true { log.push("get yes"); return true; }
  get self(): G { log.push("get self"); return this; }
  get kind(): "g" { log.push("get kind"); return "g"; }
  set w(v: number) { log.push("set w " + v); }
  readonly ro: "r" = "r";
}
const g = new G();
g.lit; g.one; g.self; flush("stmt getters");
console.log(g.lit === "a", typeof g.one, g.yes ? 1 : 2, g.lit ?? "z", g.self?.n, g.self!.n, g.kind === "g" ? "G" : "?"); flush("folded getters");
if (g.kind === "g") log.push("then"); flush("if getter");
switch (g.kind) { case "g": log.push("case"); }
flush("switch getter");
console.log(`${g.lit}`, g.lit + g.lit, g.lit.length, g.one + g.one, g.one * 2, -g.one, !g.yes); flush("arith getters");
g.w = g.one; g.n += g.one; flush("write");

// as const is read-only only at the type level: a write through an alias is seen
const cfg = { n: 1, s: "x", inner: { k: true } } as const;
(cfg as { n: number }).n = 2;
(cfg as { s: string }).s = "y";
(cfg.inner as { k: boolean }).k = false;
console.log(cfg.n, cfg.s, cfg.inner.k, cfg.n === 1, cfg.s === "x" ? "old" : "new", cfg.inner.k ? "T" : "F");
const tp = [1, "two"] as const;
(tp as unknown as (number | string)[])[0] = 9;
console.log(tp[0], tp.length, tp[0] === 1);
class R { readonly k: "a" | "b" = "a"; readonly lit: 5 = 5; static readonly S: 7 = 7; }
const r = new R();
(r as { k: string }).k = "b";
console.log(r.k, r.k === "a", r.lit, R.S);
let narrow: "p" | "q" = "p";
function flip(): void { narrow = "q"; }
if (narrow === "p") { flip(); console.log(narrow, (narrow as string) === "p"); }
let lv: 1 = 1; const cv = 3; const cs = "k";
console.log(lv + cv, cs + lv, cs.length, cv * cv, cs === "k", cv > 2 ? "big" : "small");

// unused results must still be evaluated and still throw
t("unused parse", (): string => { JSON.parse("{bad"); return "no throw"; });
t("unused null deref", (): string => { const x: G | null = [g, null][1]!; x!.n; return "no throw"; });
t("unused getter", (): string => { g.lit; return log.pop() ?? "not evaluated"; });
t("unused new", (): string => { new G(); class T { constructor() { log.push("ctor"); } } new T(); return log.pop() ?? "not evaluated"; });
t("unused index", (): string => { const a: number[] = []; const u: unknown = undefined; (u as number[])[0]; return "no throw"; });
t("unused call chain", (): string => { [1, 2].map((x: number): number => { log.push("cb" + x); return x; }); return log.splice(0).join("+"); });
t("unused toString", (): string => { const o = { toString(): string { log.push("ts"); return "s"; } }; `${o}`; String(o); "" + o; return log.splice(0).join("+"); });
t("unused arith valueOf", (): string => { const o = { valueOf(): number { log.push("vo"); return 1; } }; +o; return log.splice(0).join("+"); });
t("unused compare", (): string => { g.lit === "a"; g.one < 2; return log.splice(0).join("+"); });
t("unused cond", (): string => { g.yes ? g.lit : g.one; g.yes && g.lit; g.yes || g.one; return log.splice(0).join("+"); });
t("dead store", (): string => { let x = g.one; x = g.one; let y = g.lit; return log.splice(0).join("+"); });
t("unused throw fn", (): string => { const f = (): number => { throw new RangeError("x"); }; const unused = f(); return "no throw"; });
t("unused in", (): string => { const u: unknown = null; "a" in (u as object); return "no throw"; });
t("unused instanceof getter", (): string => { g.self instanceof G; return log.splice(0).join("+"); });
t("unused array lit", (): string => { [g.lit, g.one]; ({ a: g.lit }); return log.splice(0).join("+"); });
t("unused await-free async", (): string => { (async (): Promise<void> => { log.push("async body"); })(); return log.splice(0).join("+"); });
t("unused spread", (): string => { const it = { *[Symbol.iterator](): Generator<number> { log.push("iter"); yield 1; } }; [...it]; return log.splice(0).join("+"); });
t("unused destructure", (): string => { const { lit } = g; const [a] = [g.one]; return log.splice(0).join("+"); });
t("unused div", (): string => { const z = 0; const q = 1 / z; const m = 5 % z; return String(q) + String(m); });
