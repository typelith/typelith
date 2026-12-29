// A computed key of a dictionary is evaluated once, in order, also when its type has a single value.
function key(): "x" { console.log("key"); return "x"; }
function value(n: number) { console.log("value", n); return n; }
const d: Record<string, number> = { a: value(1), [key()]: value(7), b: value(2) };
console.log(Object.entries(d).join(" "));
const { [key()]: v, ...rest } = d;
console.log(v, Object.keys(rest).join());
function fails(): "x" { throw new Error("key threw"); }
try { const e: Record<string, number> = { [fails()]: value(9) }; console.log(e["x"]); } catch (e) { console.log((e as Error).message); }
const K = "k", Keys = { one: "one" } as const;
const plain: Record<string, number> = { [K]: 1, [Keys.one]: 2, [`${K}2`]: 3 };
console.log(JSON.stringify(plain));
function build() { const obj: Record<string, number> = { [late]: 1 }; return obj["x"]; }
function take() { const { [late]: n } = d; return n; }
for (const f of [build, take]) {
  try { f(); throw new Error("skipped key read"); } catch (e) { if (!(e instanceof ReferenceError)) throw e; }
}
const late = "x";
export {};
