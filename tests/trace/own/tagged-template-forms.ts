// Tagged templates: tag forms (console.log, fields, statics, async, generators, non-null and nested member tags).
function id(s: TemplateStringsArray, ..._v: unknown[]): TemplateStringsArray { return s; }
console.log`hi ${1} there`;
class F {
  a = id`field`;
  static s = id`static`;
}
console.log(new F().a === new F().a, F.s.raw[0]);
async function af(): Promise<TemplateStringsArray> { await null; return id`async ${1}`; }
function* gen(): Generator<TemplateStringsArray> { yield id`gen`; yield id`gen`; }
const [g1, g2] = [...gen()];
console.log(g1 === g2);
af().then((a) => af().then((b) => console.log(a === b, a.raw.join("|"))));
const fnTag = (s: TemplateStringsArray, ...n: number[]): number => n.reduce((x, y) => x + y, s.length);
const maybe: typeof fnTag | null = Math.random() > 2 ? null : fnTag;
console.log(maybe!`${1}${2}${3}`);
const box = { inner: { t: fnTag } };
console.log(box.inner.t`${10}`, box["inner"].t`${20}`);
