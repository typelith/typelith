// Tagged templates: standard semantics in the native subset.

// basic: strings + substitutions, identity of the template object
function tag(strings: TemplateStringsArray, ...values: unknown[]): string {
  let out = "";
  for (let i = 0; i < strings.length; i++) {
    out += "[" + strings[i] + "]";
    if (i < values.length) out += "<" + String(values[i]) + ">";
  }
  return out;
}
const x = 1;
const y = "two";
console.log(tag`a${x}b${y}c`);
console.log(tag`no subs`);
console.log(tag``);
console.log(tag`${x}`);
console.log(tag`${x}${y}`);

// cooked vs raw
function show(s: TemplateStringsArray, ..._v: unknown[]): string {
  return JSON.stringify(s) + " raw=" + JSON.stringify(s.raw) + " len=" + s.length + "/" + s.raw.length;
}
console.log(show`line\nbreak\t\x41\u0042\u{43} \\ \``);
console.log(show`a${0}\n${1}b`);

// invalid escapes: cooked undefined, raw kept
function cooked(s: TemplateStringsArray, ..._v: unknown[]): string {
  const parts: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    parts.push(c === undefined ? "undefined" : JSON.stringify(c));
  }
  return parts.join(",") + " | " + s.raw.join(",");
}
console.log(cooked`\unicode and \u{110000} ${1} \xg ok`);
console.log(cooked`\01 ${2} fine`);

// identity: same site, every evaluation the same object; different sites differ
function id(s: TemplateStringsArray, ..._v: unknown[]): TemplateStringsArray { return s; }
function site(): TemplateStringsArray { return id`same`; }
const a1 = site();
const a2 = site();
console.log(a1 === a2, a1.raw === a2.raw);
const b1 = id`same`;
const b2 = id`same`;
console.log(a1 === b1, b1 === b2);
const seen: TemplateStringsArray[] = [];
for (let i = 0; i < 3; i++) seen.push(id`loop ${i}`);
console.log(seen[0] === seen[1], seen[1] === seen[2]);

// cache keyed by the template object (what libraries do)
const cache = new Map<TemplateStringsArray, number>();
let compiles = 0;
function cached(s: TemplateStringsArray, ...v: number[]): number {
  let n = cache.get(s);
  if (n === undefined) {
    compiles++;
    n = s.join("").length;
    cache.set(s, n);
  }
  return n + v.length;
}
for (let i = 0; i < 4; i++) cached`abc${i}def`;
cached`other`;
console.log("compiles", compiles, "entries", cache.size);

// member tag: this binding
class Html {
  prefix = "<";
  render(strings: TemplateStringsArray, ...vals: string[]): string {
    return this.prefix + String.raw({ raw: strings }, ...vals) + ">";
  }
}
const h = new Html();
console.log(h.render`div class=${"x"}`);
const holder = { scale: 10, tag(s: TemplateStringsArray, n: number): number { return this.scale * n + s.length; } };
console.log(holder.tag`a${4}b`);

// chained / nested tags
function chain(s: TemplateStringsArray): (s2: TemplateStringsArray) => string {
  return (s2: TemplateStringsArray) => s.join("") + "+" + s2.join("");
}
console.log(chain`first``second`);
console.log(tag`outer ${tag`inner ${x}`} end`);

// generic tag, non-string results
function pick<T>(s: TemplateStringsArray, ...vals: T[]): T[] {
  return vals.filter((_, i) => s[i + 1] !== "!");
}
const nums: number[] = pick`${1}!${2}?${3}`;
console.log(nums);
function count(s: TemplateStringsArray, ..._v: number[]): number { return s.length; }
console.log(count`a${1}b${2}c` + 1);
const obj = ((s: TemplateStringsArray, v: number) => ({ head: s[0], v }))`h${5}`;
console.log(obj.head, obj.v);

// String.raw
console.log(String.raw`C:\new\table${1 + 1}\x`);
console.log(String.raw`\u{zz}${"q"}\`` + "|" + String.raw``);
console.log(String.raw({ raw: ["a", "b", "c"] }, 1, 2, 3));

// argument evaluation order: tag first, then substitutions left to right
const log: string[] = [];
function getTag(): (s: TemplateStringsArray, ...v: number[]) => number {
  log.push("tag");
  return (s: TemplateStringsArray, ...v: number[]) => v.length + s.length;
}
function val(n: number): number { log.push("v" + n); return n; }
console.log(getTag()`${val(1)}-${val(2)}`, log.join(","));

// readonly views of the template object
function asArray(s: readonly string[]): string { return s.map((p) => p.toUpperCase()).join("/"); }
console.log(asArray(id`p${0}q`), [...id`r${0}s`].length, Array.isArray(id`t`), Array.isArray(id`t`.raw));

// static method tag, sites inside methods / closures / generics keep one object per site
class Css {
  static count = 0;
  static css(s: TemplateStringsArray, ...v: string[]): string { Css.count++; return s.join(v[0] ?? ""); }
  site(): TemplateStringsArray { return id`method site`; }
}
console.log(Css.css`a${"-"}b${"+"}c`, Css.count);
console.log(new Css().site() === new Css().site());
const makers = [1, 2].map(() => () => id`closure site`);
console.log(makers[0]!() === makers[1]!());
function generic<T>(v: T): TemplateStringsArray { return id`generic ${v}`; }
console.log(generic(1) === generic("s"), generic(1).raw.join("|"));

// the template object is an ordinary array to everything that reads it
const t0 = id`k${1}l${2}m`;
console.log(JSON.stringify(t0), Object.keys(t0).join(","), t0.indexOf("l"), t0.slice(1).length, String(t0), `${t0.raw}`);
console.log(t0);
