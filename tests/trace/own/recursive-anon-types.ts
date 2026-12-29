// Recursive anonymous types: unions that come back to themselves through an array (Lapis
// `Child` / `ClassValue`), an object type alias whose members refer to itself, and a JSON-like union through a
// dictionary.
class View {
  tag: string;
  kids: Child;
  constructor(tag: string, kids: Child) {
    this.tag = tag;
    this.kids = kids;
  }
}
type Child = View | string | number | boolean | null | undefined | readonly Child[];

function render(c: Child, out: string[]): void {
  if (c === null || c === undefined || typeof c === "boolean") return;
  if (typeof c === "string") {
    out.push(c);
    return;
  }
  if (typeof c === "number") {
    out.push("#" + c);
    return;
  }
  if (c instanceof View) {
    out.push("<" + c.tag + ">");
    render(c.kids, out);
    out.push("</" + c.tag + ">");
    return;
  }
  for (const k of c) render(k, out);
}

const tree: Child = [
  "a",
  new View("p", ["b", 1, [true, null, ["c", undefined]]]),
  [[[2]]],
  new View("q", []),
];
const parts: string[] = [];
render(tree, parts);
console.log(parts.join(" "));

type ClassValue = string | false | null | undefined | readonly ClassValue[];
function collect(value: ClassValue, parts: string[]): void {
  if (typeof value === "string") {
    if (value.trim() !== "") parts.push(value.trim());
    return;
  }
  if (value === false || value === null || value === undefined) return;
  for (const item of value) collect(item, parts);
}
function cx(...values: ClassValue[]): string {
  const parts: string[] = [];
  collect(values, parts);
  return parts.join(" ");
}
console.log(cx("btn", false, ["primary", [" big ", null, [undefined, "x"]]], ""));

type Tree = { value: number; children: Tree[] };
function sum(t: Tree): number {
  let s = t.value;
  for (const c of t.children) s += sum(c);
  return s;
}
function depth(t: Tree): number {
  let d = 0;
  for (const c of t.children) {
    const k = depth(c);
    if (k > d) d = k;
  }
  return d + 1;
}
const forest: Tree = { value: 1, children: [{ value: 2, children: [] }, { value: 3, children: [{ value: 4, children: [] }] }] };
console.log(sum(forest), depth(forest));

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
function show(j: Json): string {
  if (j === null) return "null";
  if (typeof j === "string") return JSON.stringify(j);
  if (typeof j === "number" || typeof j === "boolean") return String(j);
  if (Array.isArray(j)) return "[" + j.map(show).join(",") + "]";
  const keys = Object.keys(j);
  return "{" + keys.map((k) => k + ":" + show(j[k] ?? null)).join(",") + "}";
}
const doc: Json = { name: "lith", tags: ["a", "b"], nested: { ok: true, n: 2, none: null } };
console.log(show(doc));
