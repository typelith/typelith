// @deviation: #19 — console.log prints the groups of a match as a plain object, without `[Object: null prototype]`.
const pats: RegExp[] = [/(a)\1/, /\k<x>(?<x>a)/, /a(?=b)/, /(?<!a)b/, /[a]/v, /a{2}/];
for (const re of pats) console.log(String(re), re.test("aab"));
const m = /(?<w>b)/.exec("abc");
if (m !== null) {
  console.log(m.index, m.input, m.groups?.["w"]);
  console.log(Object.keys(m).join(","));
  console.log(m);
}
