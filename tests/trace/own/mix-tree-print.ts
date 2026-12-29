// A JSON-like pretty printer over a tree of tagged values.
type Value =
  | { t: "null" }
  | { t: "bool"; v: boolean }
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "arr"; items: Value[] }
  | { t: "obj"; keys: string[]; vals: Value[] };

function quote(s: string): string {
  let out = '"';
  for (const c of s) {
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (c === "\n") out += "\\n";
    else if (c.charCodeAt(0) < 32) out += "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
    else out += c;
  }
  return out + '"';
}
function render(v: Value, indent: string, step: string): string {
  switch (v.t) {
    case "null":
      return "null";
    case "bool":
      return v.v ? "true" : "false";
    case "num":
      return Number.isFinite(v.v) ? String(v.v) : "null";
    case "str":
      return quote(v.v);
    case "arr": {
      if (v.items.length === 0) return "[]";
      const inner = indent + step;
      const parts = v.items.map((x) => inner + render(x, inner, step));
      return "[\n" + parts.join(",\n") + "\n" + indent + "]";
    }
    case "obj": {
      if (v.keys.length === 0) return "{}";
      const inner = indent + step;
      const parts: string[] = [];
      for (let i = 0; i < v.keys.length; i++) parts.push(`${inner}${quote(v.keys[i]!)}: ${render(v.vals[i]!, inner, step)}`);
      return "{\n" + parts.join(",\n") + "\n" + indent + "}";
    }
  }
}
function compact(v: Value): string {
  switch (v.t) {
    case "arr":
      return "[" + v.items.map(compact).join(",") + "]";
    case "obj":
      return "{" + v.keys.map((k, i) => quote(k) + ":" + compact(v.vals[i]!)).join(",") + "}";
    default:
      return render(v, "", "");
  }
}
const num = (v: number): Value => ({ t: "num", v });
const str = (v: string): Value => ({ t: "str", v });
const obj = (keys: string[], vals: Value[]): Value => ({ t: "obj", keys, vals });
const arr = (items: Value[]): Value => ({ t: "arr", items });
const doc = obj(
  ["name", "version", "tags", "nested", "empty", "flags", "weird"],
  [
    str("ts2wasm"),
    num(1.5),
    arr([str("a"), str("b\"q"), num(-0), num(1e21)]),
    obj(["deep", "list"], [obj(["x"], [{ t: "null" }]), arr([arr([]), arr([num(1)])])]),
    obj([], []),
    arr([{ t: "bool", v: true }, { t: "bool", v: false }, num(NaN)]),
    str("tab\there\nnew\\line"),
  ],
);
console.log(render(doc, "", "  "));
console.log(compact(doc));
function count(v: Value): number {
  if (v.t === "arr") return 1 + v.items.reduce((a, x) => a + count(x), 0);
  if (v.t === "obj") return 1 + v.vals.reduce((a, x) => a + count(x), 0);
  return 1;
}
console.log(count(doc));
