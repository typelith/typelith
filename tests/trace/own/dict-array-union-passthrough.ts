// An array | dictionary union passed on as is (TSS1045 accepts it when the target has a dictionary member that takes the
// source's): the value keeps its representation through every hop.
type V = string | number | null;
type Params = readonly V[] | Readonly<Record<string, V>>;

function describe(p: Params): string {
  if (Array.isArray(p)) return "array " + (p as readonly V[]).join(",");
  const d = p as Readonly<Record<string, V>>;
  return "dict " + Object.keys(d).map((k) => k + "=" + String(d[k])).join(",");
}
function forward(p: Params): string {
  return describe(p);
}
function forwardOptional(p?: Params): string {
  return p === undefined ? "none" : forward(p);
}
function fromMutable(p: V[] | Record<string, V>): string {
  const q: Params = p;
  return forward(q);
}
const kept: Params[] = [];
function keep(p: Params): void {
  kept.push(p);
}

console.log(forward([1, "a", null]));
console.log(forward({ a: 1, b: null }));
console.log(forwardOptional({ k: "v" }));
console.log(forwardOptional());
console.log(fromMutable({ x: 2 }));
console.log(fromMutable([3]));
const named: Record<string, V> = { id: 7 };
named["late"] = "added";
keep(named);
keep([4, 5]);
console.log(kept.map(describe).join(" | "));
