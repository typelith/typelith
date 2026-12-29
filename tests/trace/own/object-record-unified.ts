// One object representation: Record / index-signature values are ordinary objects. Shape objects flow into
// Record views and back (TSS1045 lifted), named members sit next to an index signature (TSS1009 lifted), dynamic keys
// read / write / delete / `in` through the same object, key order is JS own-key order.
interface Scores { total: number; [player: string]: number }
const s: Scores = { total: 0 };
for (const [p, n] of [["ann", 3], ["bob", 5], ["ann", 4]] as const) {
  s[p] = (s[p] ?? 0) + n;
  s.total += n;
}
console.log(s, Object.keys(s), s.total, s["ann"], "bob" in s, "carl" in s, JSON.stringify(s));

const point = { x: 1, y: 2 };
const view: Record<string, number> = point;
view["z"] = 3;
for (const k in view) console.log(k, view[k]);
console.log(point, Object.entries(view), delete view["x"], Object.keys(point), "x" in point);

function count(words: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const w of words) out[w] = (out[w] ?? 0) + 1;
  return out;
}
const c = count(["b", "a", "b", "10", "c", "2", "a"]);
console.log(c, Object.keys(c), JSON.stringify(c));
for (const k in c) {
  if (c[k] === 1) delete c[k];
}
console.log(c, Object.values(c));

// a record round trip through JSON and structuredClone
const parsed = JSON.parse('{"b":1,"a":{"x":[1,2],"y":null},"3":true}') as Record<string, unknown>;
console.log(parsed, Object.keys(parsed), parsed["a"], "3" in parsed);
parsed["c"] = "new";
delete parsed["b"];
const back: Record<string, unknown> = JSON.parse(JSON.stringify(parsed));
console.log(JSON.stringify(back), Object.keys(back), structuredClone(back));

// spread, Object.assign and rest of records, interfaces and unions keep the runtime keys in order
interface Opts { a: number; b?: string; c?: boolean }
const o: Opts = { a: 1 };
o.c = true;
const u: Opts | { a: number; z: number } = Math.random() < 2 ? o : { a: 2, z: 3 };
const { a, ...rest } = u;
const tgt: Record<string, unknown> = { q: 0 };
console.log({ ...o }, { ...view, ...c }, Object.assign(tgt, o, c), a, rest, { ...u, a: 9 });
const { total, ...players } = s;
console.log(total, players, Object.keys(players));
