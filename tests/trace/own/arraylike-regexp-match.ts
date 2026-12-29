// lib interfaces that extend Array (RegExpExecArray / RegExpMatchArray): every array member, iteration and destructuring
// form works on exec / match / matchAll results, alongside their own index / input / groups.
const m = /(\d+)-(\d+)(x)?/.exec("at 12-345 end")!;
console.log(m.length, m[0], m[1], m.index, m.input.length);
for (let i = 0; i < m.length; i++) console.log("idx", i, m[i]);
const j = 1;
console.log(m[j], m[j + 1], m[j + 2]);
console.log(m.join("|"), m.join());
console.log(m.map((x) => (x === undefined ? "<u>" : x.length)).join(","));
console.log(m.slice(1).join("+"), m.slice(-1)[0]);
console.log(m.indexOf("345"), m.indexOf(undefined), m.lastIndexOf("12"));
console.log(m.includes("12"), m.includes("zz"), m.includes(undefined));
console.log(m.filter((x) => x !== undefined).join("/"));
m.forEach((x, i) => console.log("each", i, x));
console.log(m.at(0), m.at(-1), m.at(-2));
console.log(m.find((x) => x !== undefined && x.length === 3), m.findIndex((x) => x === undefined));
console.log(m.some((x) => x === undefined), m.every((x) => x !== undefined));
console.log(m.reduce((acc, x) => acc + (x ?? "").length, 0));
for (const g of m) console.log("of", g);
const [all, a, b, c] = m;
console.log(all, a, b, c);
const [, ...groups] = m;
console.log(groups.length, groups.join(";"));
console.log([...m].length, Array.from(m).length, Array.isArray(m));
const arr: (string | undefined)[] = m;
console.log(arr[j], arr.length);
const mm = "abcab".match(/(a)(b)/)!;
console.log(mm.index, mm.join(","), mm.map((x) => (x ?? "").toUpperCase()).join(""));
const [whole, ga] = mm;
console.log(whole, ga);
const gl = "abab".match(/b/g)!;
console.log(gl.length, gl.map((x, i) => (x ?? "") + i).join(","), gl.indexOf("b"), gl.slice(1).length);
for (const x of gl) console.log("gl", x);
for (const r of "k1=v1;k2=v2".matchAll(/(\w+)=(\w+)/g)) {
  const [, key, val] = r;
  console.log(r.index, key, val, r.slice(1).join("="), r.includes("v2"));
}
const re = /(?<w>o)/g;
let e: RegExpExecArray | null;
while ((e = re.exec("foo")) !== null) console.log(e.index, e.groups?.["w"], e.at(-1), e.join("/"));
function firstGroup(r: RegExpExecArray | null): string {
  if (r === null) return "none";
  const [, g] = r;
  return g ?? "undef";
}
console.log(firstGroup(/(q)?z/.exec("z")), firstGroup(/(y)/.exec("y")), firstGroup(/w/.exec("v")));
