// Non-constant computed keys in object literals whose type is a pure string-index object
// (the subset wants a dictionary context, TSS1027): keys are evaluated before values, in source order, after
// spreads; insertion order is the key order.
function tag(k: string, v: number): Record<string, number> {
  return { [k]: v, ["x" + k]: v * 2 };
}
const r = tag("a", 1);
console.log(Object.keys(r).join(","), r["a"], r["xa"]);

const base: Record<string, string> = { a: "1", b: "0" };
const merged: Record<string, string> = { ...base, ["b" + ""]: "2", ["c" + base["a"]]: "4" };
console.log(JSON.stringify(merged));

let order = "";
const k = (s: string): string => { order += "k" + s; return s; };
const v = (s: string): string => { order += "v" + s; return s; };
const o: Record<string, string> = { [k("p")]: v("1"), [k("q")]: v("2"), [k("p")]: v("3") };
console.log(order, JSON.stringify(o), Object.keys(o).length);
