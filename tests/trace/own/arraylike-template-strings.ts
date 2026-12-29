// lib interfaces that extend Array (TemplateStringsArray): every array member, iteration and destructuring form works on
// the template object, alongside its own `raw`.
function strs(s: TemplateStringsArray, ..._v: unknown[]): TemplateStringsArray {
  return s;
}
const s = strs`a${1}bb${2}ccc${3}`;
const t = strs`x`;
console.log(s.length, s[0], s[3], t.length, t[0]);
for (let i = 0; i < s.length; i++) console.log("idx", i, s[i], s[i]!.length);
const k = 2;
console.log(s[k], s[k - 2], s[10]);
console.log(s.join("|"), s.join(), t.join("-"));
console.log(s.map((x, i) => x.toUpperCase() + i).join(","));
console.log(s.slice(1).join("+"), s.slice(-2, -1).length);
console.log(s.indexOf("bb"), s.indexOf("zz"), s.lastIndexOf("ccc"));
console.log(s.includes("ccc"), s.includes("q"));
console.log(s.filter((x) => x.length > 1).join("/"));
s.forEach((x, i, arr) => console.log("each", i, x, arr.length));
console.log(s.at(0), s.at(-1), s.at(9));
console.log(s.find((x) => x.startsWith("c")), s.findIndex((x) => x === "bb"), s.findLast((x) => x.length === 1));
console.log(s.some((x) => x === ""), s.every((x) => typeof x === "string"));
console.log(s.reduce((acc, x) => acc + x.length, 0), s.reduceRight((acc, x) => acc + x, ">"));
console.log(s.concat(["z"]).join(","), s.flatMap((x) => [x, x.length]).join(","));
console.log([...s.keys()].join(","), [...s.entries()].map(([i, x]) => `${i}=${x}`).join(","));
for (const x of s) console.log("of", x);
for (const x of s.values()) console.log("values", x);
const [first, second, ...rest] = s;
console.log(first, second, rest.length, rest.join("."));
const [, only] = t;
console.log(only === undefined);
console.log([...s].length, Array.from(s).join(""), Array.isArray(s));
console.log(s.toString(), String(t), `${s}`);
const ro: readonly string[] = s;
console.log(ro.length, ro.join(":"));
console.log(s.raw.join("|"), s.raw.length, s.raw[1], s.raw.map((x) => x.length).join(","));
function count(arr: readonly string[]): number {
  return arr.length;
}
console.log(count(s), count(s.raw));
function tag(parts: TemplateStringsArray, ...vals: number[]): string {
  let out = "";
  parts.forEach((p, i) => {
    out += p;
    if (i < vals.length) out += `<${vals[i]}>`;
  });
  return out + "#" + parts.map((p) => p.length).join("");
}
console.log(tag`one ${1} two ${2} three`);
const box = { t: tag };
console.log(box.t`m${7}n`);
