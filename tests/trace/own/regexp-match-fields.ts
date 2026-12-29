// RegExp match results carry index / input / groups; non-participating groups are undefined elements.
const s = "on 2024-05 and 1999-12, x";
const re = /(?<y>\d{4})-(?<m>\d\d)(?<z>!)?/;
const m = re.exec(s);
if (m) {
  console.log(m.index, m.input === s, m[0], m.length);
  const g = m.groups;
  console.log(g ? `${g["y"]} ${g["m"]} ${String(g["z"])} ${Object.keys(g).join(",")}` : "no groups");
  console.log(m.map((x) => (x === undefined ? "<u>" : x)).join("|"));
  console.log(JSON.stringify(m));
  const copy = m.slice();
  console.log(copy.length, copy[1]);
}
const plain = /a(b)?/.exec("xxa");
console.log(plain?.index, plain?.groups, plain?.[1]);
const gre = /(\d)(\d)/g;
let r: RegExpExecArray | null;
while ((r = gre.exec("12 34 56")) !== null) console.log("g", r.index, r[1], r[2], gre.lastIndex);
const mm = "abcabc".match(/b/);
console.log(mm?.index, mm?.input);
const all = "abcabc".match(/b/g);
console.log(all?.index, all?.input, all?.length);
for (const x of "k1=v1;k2=v2".matchAll(/(?<k>\w+)=(?<v>\w+)/g)) {
  console.log("all", x.index, x.groups?.["k"], x.groups?.["v"], x.input.length);
}
console.log("2024-05".replace(/(?<y>\d+)-(?<m>\d+)/, (...args: unknown[]) => {
  const groups = args[args.length - 1] as Record<string, string>;
  return `${groups["m"]}/${groups["y"]} @${String(args[args.length - 3])}`;
}));
const dup = /(?<a>x)|(?<a>y)/.exec("y");
console.log(dup?.groups?.["a"], dup?.[1], dup?.[2]);
const g2 = m?.groups;
console.log(g2 === m?.groups);
