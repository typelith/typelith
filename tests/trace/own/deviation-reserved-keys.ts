// @deviation: #75 — a property whose name is the text by which the compiler stores a symbol key counts as one: `Object.keys`, `for…in` and JSON leave it out.
type Loose = Record<string, unknown>;
const text = '{"@\\u0001iterator":1,"@\\u0002x":2,"y":3}';
const parsed = JSON.parse(text) as Loose, built: Loose = {}, seen: string[] = [];
for (const [first, rest] of [["@\x01", "iterator"], ["@\x02", "x"], ["", "y"]] as const) built[first + rest] = rest;
for (const d of [parsed, built, { ...parsed }]) {
  for (const k in d) seen.push(k);
  console.log(JSON.stringify(Object.keys(d)), JSON.stringify(d), JSON.stringify(seen.splice(0)), d["@\x01" + "iterator"] !== undefined, "@\x01" + "iterator" in d);
}
