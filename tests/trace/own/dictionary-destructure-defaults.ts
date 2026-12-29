let log = ""; const t = (s: string, v: number): number => { log += s; return v; };
const r: Record<string, number> = { b: 1, 2: 2, a: 3, 1: 4 };
const { a, zz = t("d", 9), ...rest } = r; console.log(a, zz, JSON.stringify(rest), Object.keys(rest).join(), log);
rest["new"] = 1; console.log("new" in r, rest === r);
const key = "b"; const { [key]: kv, [`${"a"}`]: kw = 5 } = r; console.log(kv, kw);
let x: number | undefined = 0, y: number | undefined = 0; ({ a: x, b: y } = r); console.log(x, y);
function f({ a: fa, m = 7 }: Record<string, number>): number { return fa! + m; } console.log(f({ a: 1 }), f({ a: 1, m: 2 }));
function* g(q: Record<string, number>): Generator<number> { const { a: ga, ...gr } = q; yield ga!; yield Object.keys(gr).length; } console.log([...g(r)].join());
const nested: Record<string, Record<string, number>> = { o: { p: 1 } }; const { o: { p } = { p: 5 }, n: { p: p2 } = { p: 6 } } = nested; console.log(p, p2);
const { 1: one, ["2"]: two } = r; console.log(one, two);
const u: Record<string, number | undefined> = { e: undefined }; const { e = 3, ...ur } = u; console.log(e, Object.keys(ur).length);
const fns: Record<string, () => number> = { h: () => 1 }; const { h } = fns; console.log(h!());
for (const { a: la } of [r]) console.log(la);
const emp: Record<string, string> = {}; const { ...c } = emp; console.log(JSON.stringify(c), c === emp);
const order: Record<string, number> = { z: 1, y: 2, 10: 3, 9: 4 }; const { y: _y, ...o2 } = order; console.log(Object.keys(o2).join());
// Exercise both branches of defaults in assignment patterns and parameter bindings.
let assigned: number | undefined = 0;
({ o: { p: assigned } = { p: 7 } } = nested); console.log(assigned);
({ missing: { p: assigned } = { p: 8 } } = nested); console.log(assigned);
function nestedParam({ o: { p } = { p: 9 } }: Record<string, Record<string, number>> = { o: { p: 10 } }): void {
  console.log(p);
}
nestedParam(nested); nestedParam({}); nestedParam();
function dictionaryParam(d: Record<string, number> = { p: 11 }): void {
  const { p } = d; console.log(p);
}
dictionaryParam();
