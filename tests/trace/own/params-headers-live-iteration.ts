// Iterating URLSearchParams and Headers reads the entries as they are at each step.
const p = new URLSearchParams("a=1");
const it = p.values();
p.set("a", "2");
console.log(it.next().value, it.next().done);

for (const keys of [new URLSearchParams("a=1&b=2").keys(), new Headers({ a: "1", b: "2" }).keys()]) {
  for (const first of keys) { if (first !== "a") throw new Error("first key"); break; }
  if (keys.next().value !== "b") throw new Error("break closed the iterator");
}
const url = new URL("https://example.org/?a=1&b=2&c=3");
const seen: string[] = [];
for (const [k, v] of url.searchParams) {
  seen.push(k + v);
  if (k === "a") url.search = "?x=7&y=8";
}
console.log(seen.join());
const removed: string[] = [];
const q = new URLSearchParams("a=1&b=2&c=3");
for (const k of q.keys()) { removed.push(k); if (k === "a") q.delete("b"); }
console.log(removed.join(), [...q.entries()].map((e) => e.join("=")).join("&"));

const h = new Headers([["b", "2"], ["a", "1"], ["set-cookie", "x"], ["set-cookie", "y"], ["a", "3"]]);
console.log(JSON.stringify([...h]), [...h.keys()].join(), [...h.values()].join(";"));
const visited: string[] = [];
h.forEach((v, k) => { visited.push(k + "=" + v); if (k === "a") h.delete("b"); });
console.log(visited.join("|"));
const values = h.values();
h.set("a", "new");
console.log(values.next().value);
h.append("zz", "last");
console.log([...values].join("|"));
const steps: string[] = [];
for (const [k] of h) { steps.push(k); if (k === "a") h.append("b", "back"); }
console.log(steps.join());
