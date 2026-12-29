// Values and keys snapshots; building maps of maps.
const graph = new Map<string, Set<string>>();
function edge(a: string, b: string): void {
  if (!graph.has(a)) graph.set(a, new Set<string>());
  if (!graph.has(b)) graph.set(b, new Set<string>());
  graph.get(a)!.add(b);
  graph.get(b)!.add(a);
}
edge("a", "b");
edge("b", "c");
edge("c", "d");
edge("a", "c");
edge("e", "f");
for (const k of graph.keys()) {
  let ns = "";
  for (const n of graph.get(k)!.values()) ns += n;
  console.log(k, ns);
}
function component(start: string): string {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const v = stack.pop()!;
    if (seen.has(v)) continue;
    seen.add(v);
    for (const n of graph.get(v)!.values()) if (!seen.has(n)) stack.push(n);
  }
  let out = "";
  for (const v of seen.values()) out += v;
  return out;
}
console.log(component("a"), component("f"));
