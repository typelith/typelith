// RegExp objects (packages/std/src/text/regexp.ts; matchers compiled at compile time): literals and
// constant `new RegExp`, flags, source escaping, exec / test with the lastIndex protocol of g and y,
// toString, RegExp.escape. Match arrays are printed through join / JSON (ours have no index /
// input / groups yet).
function show(m: (string | undefined)[] | null): string {
  return m === null ? "null" : JSON.stringify(m);
}

const re = /(\d+)-(\d+)?/g;
console.log(re.source, re.flags, re.global, re.sticky, re.ignoreCase, re.multiline, re.dotAll, re.unicode, re.hasIndices, re.lastIndex);
console.log(String(re), `${re}`, re.toString());
const s = "a 12-34 b 5- c 6-7";
let m = re.exec(s);
while (m !== null) {
  console.log(show(m), m.length, re.lastIndex);
  m = re.exec(s);
}
console.log(re.lastIndex, re.test(s), re.lastIndex, re.test(s), re.test(s), re.test(s), re.lastIndex);

// sticky: only at lastIndex
const st = new RegExp("ab", "y");
console.log(st.test("abab"), st.lastIndex, st.test("abab"), st.lastIndex, st.test("abab"), st.lastIndex);
st.lastIndex = 1;
console.log(show(st.exec("xab")), st.lastIndex, show(st.exec("xab")), st.lastIndex);

// non-global ignores lastIndex
const ng = RegExp("o");
ng.lastIndex = 5;
console.log(show(ng.exec("foo")), ng.lastIndex);

// flags are normalized; every evaluation of a literal is a new object
const all = new RegExp("x", "ysmigd");
console.log(all.flags, all.hasIndices, all.dotAll, all.unicodeSets, /x/v.unicodeSets, /x/v.flags);
const objs: RegExp[] = [];
for (let i = 0; i < 2; i++) objs.push(/z/g);
objs[0]!.lastIndex = 1;
console.log(objs[0] === objs[1], objs[1]!.lastIndex);

// source escaping
const srcs: RegExp[] = [new RegExp(""), new RegExp("/"), new RegExp("a/b"), /[/]/, /\//, new RegExp("\n"), /a b/];
for (const r of srcs) console.log(JSON.stringify(r.source), String(r).length);

// classes, anchors, quantifiers, alternation, case-insensitive, dotAll, multiline
const cases: [RegExp, string][] = [
  [/^\s*(\w+)\s*=\s*(.*?)\s*$/, "  key = some value  "],
  [/colou?r/i, "The COLOR and the colour"],
  [/a.c/s, "a\nc"],
  [/a.c/, "a\nc"],
  [/^b/m, "a\nb"],
  [/(cat|dog)s?/g, "dogs and cats"],
  [/[^aeiou\s]+/g, "hello world"],
  [/\bfoo\b/, "a foo b"],
  [/x{2,3}/g, "xxxxxxx"],
  [/x{2,3}?/g, "xxxxxxx"],
  [/(?:ab)+/, "ababab!"],
  [/(?<year>\d{4})-(?<month>\d{2})/, "on 2024-05-17"],
  [/[à-ÿ]+/i, "CAFÉ café"],
  [/(?:(a)|b)+/, "ab"],
  [/(a*)*b/, "aaab"],
  [/(?:a??b?)*$/, "ab"],
  [/(\w+)\s\1/, "hello hello world"],
  [/\k<w>(?<w>x)/, "xx"],
  [/(?<=\$)\d+(?!\d|px)/, "cost $42 or $7px"],
  [/(?<!\$)\b\d+/, "$4 5"],
  [/(?=(a+))a*b\1/, "baaabac"],
  [/[\p{L}--[a-z]]+/v, "abcDEFé"],
  [/[\q{abc|d}x]+/v, "zabcdx"],
  [/\p{RGI_Emoji}/v, "x👍🏽y"],
  [/(?i:a)b/, "AB Ab"],
  [/^b/m, "a b"],
  [/\w+/iu, "Kk"],
  [/(z)((a+)?(b+)?(c))*/, "zaacbbbcac"],
];
for (const [r, text] of cases) console.log(String(r), show(r.exec(text)), r.test(text));

// unicode: code points vs code units
const smile = "a😀b";
console.log(show(/./gu.exec(smile)), show(/^./u.exec("😀")), show(/^./.exec("😀")).length);
console.log(/\u{1F600}/u.test(smile), /^[😀]$/u.test("😀"), /\p{L}+/u.test("héllo"), /\u{1F600}+/u.exec("x😀😀")![0]!.length);

// RegExp.escape (ES2025)
console.log(RegExp.escape("1.5 * (x + y) = $z"), RegExp.escape("a.b*c"));
