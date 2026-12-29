// Node-vs-lith regular expression differential, part 1 of 4 (basic): each regex below against
// each of the 21 inputs (test, exec / the global or sticky exec loop with lastIndex, replace, split): 30 regexes, 630 cases.
// The expected output is Node 26.12.1's.
const INPUTS: string[] = [
  "",
  "a",
  "abc",
  "ABC",
  "aBc123_",
  "foo bar  baz",
  "Hello, World!",
  "2026-12-09T13:05:59Z",
  "x=1, y=22, z=333",
  "\u03a3\u0391\u03a3 \u03c3\u03b1\u03c2 \u03c2 \u03a9\u03bc\u03ad\u03b3\u03b1",
  "stra\u00dfe STRASSE \u1e9e \u00df",
  "\u017f s S \u212a k K",
  "\u0130\u0131 Ii",
  "\u13a0\uab70 \u13e3\uabb3 \uab70\u13f8",
  "\ud83d\ude00a\ud83d\ude00b\ud83d\udc4d",
  "x\ud83dy\ude00z",
  "line1\nline2\r\nline3\u2028end",
  "aaaa",
  "ababab",
  "\t trim \u00a0 ",
  "caf\u00e9 CAF\u00c9 \u01c4\u01c5\u01c6 \ufb05\ufb06",
];

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let out = JSON.stringify([...m]) + "@" + m.index;
  if (m.groups !== undefined) out += " g" + JSON.stringify(m.groups);
  if (m.indices !== undefined) out += " d" + JSON.stringify(m.indices) + JSON.stringify(m.indices.groups);
  return out;
}

function runCase(id: number, re: RegExp): void {
  console.log("#" + id + " /" + re.source + "/" + re.flags);
  for (let k = 0; k < INPUTS.length; k++) {
    const s = INPUTS[k]!;
    re.lastIndex = 0;
    let out = re.test(s) ? "T" : "F";
    re.lastIndex = 0;
    if (re.global || re.sticky) {
      let n = 0;
      let m = re.exec(s);
      while (m !== null && n < 24) {
        out += " " + show(m) + ":" + re.lastIndex;
        if (m[0] === "") re.lastIndex = re.lastIndex + 1;
        m = re.exec(s);
        n++;
      }
      out += " .";
    } else {
      out += " " + show(re.exec(s));
    }
    re.lastIndex = 0;
    out += " r=" + JSON.stringify(s.replace(re, "[$&]"));
    re.lastIndex = 0;
    out += " s=" + JSON.stringify(s.split(re));
    console.log(id + "." + k + " " + out);
  }
}

const CASES: RegExp[] = [
  /a/,
  /abc/,
  /b/g,
  /^a/,
  /c$/,
  /^$/,
  /./g,
  /.+/,
  /\d+/g,
  /\D+/,
  /\w+/g,
  /\W/g,
  /\s+/g,
  /\S+/g,
  /\bfoo\b/,
  /\Bb\B/g,
  /[a-c]+/g,
  /[^a-z]+/g,
  /[A-Z][a-z]*/g,
  /a*/g,
  /a+?/g,
  /a{2}/g,
  /a{2,}/,
  /a{1,3}?/g,
  /(?:ab)+/g,
  /ab|cd|ef/g,
  /x=(\d+)/g,
  /\d{4}-\d{2}-\d{2}/,
  /[\d.]+/g,
  /[\-\]\\]/g,
];
for (let i = 0; i < CASES.length; i++) runCase(i, CASES[i]!);

// Node-vs-lith regular expression differential, part 2 of 4 (groups): each regex below against
// each of the 21 inputs (test, exec / the global or sticky exec loop with lastIndex, replace, split): 30 regexes, 630 cases.
// The expected output is Node 26.12.1's.
const GROUP_CASES: RegExp[] = [
  /(a)(b)?(c)/,
  /(a|b)+/g,
  /((a)|(b))+/,
  /(?<y>\d{4})-(?<m>\d\d)-(?<d>\d\d)/,
  /(?<w>\w)\k<w>/g,
  /(\w)\1/g,
  /(a)|b/g,
  /(?=a)a/g,
  /a(?!b)/g,
  /(?<=a)b/g,
  /(?<!a)b/g,
  /(?<=(\d+))x/,
  /(\w+)\s(\w+)/,
  /(?:(a)|b)*c/,
  /(a*)*/,
  /(a*)+?b/,
  /(?<a>x)|(?<b>y)/g,
  /(\d+),\s*(?<n>\w)=/g,
  /(?<first>\w)(?<rest>\w*)/dg,
  /(a)(?:b)(c)?/d,
  /(z)?a/d,
  /([ab])(?=\1)/g,
  /(?<=\$)\d+/,
  /(.)(?!\1)/g,
  /^(?:(\d)|(\w))+$/,
  /(a)\1*/g,
  /(?<x>a)(?<y>b)?\k<y>/,
  /(\d)(\d)?(\d)?/g,
  /(?:)/g,
  /()/,
];
for (let i = 0; i < GROUP_CASES.length; i++) runCase(i, GROUP_CASES[i]!);

// Node-vs-lith regular expression differential, part 4 of 4 (unicode): each regex below against
// each of the 21 inputs (test, exec / the global or sticky exec loop with lastIndex, replace, split): 33 regexes, 693 cases.
// The expected output is Node 26.12.1's.
const UNICODE_CASES: RegExp[] = [
  /./gu,
  /^.$/u,
  /😀/gu,
  /\u{1F600}/gu,
  /[😀👍]/gu,
  /[^a]/gu,
  /\ud83d/g,
  /\ud83d/gu,
  /\p{L}+/gu,
  /\P{L}+/gu,
  /\p{Script=Greek}+/gu,
  /\p{Emoji_Presentation}/gu,
  /\p{Nd}/gu,
  /[\p{L}&&\p{Ll}]+/gv,
  /[\w--\d]+/gv,
  /\p{RGI_Emoji}/gv,
  /[\q{abc|a}]/gv,
  /^line\d$/gm,
  /\n/g,
  /.+/gs,
  /^\s*|\s*$/g,
  /a/y,
  /a/gy,
  /\w/y,
  /(?:)/gu,
  /\b/g,
  /\B/g,
  /\x61\u0062\cJ/g,
  /[\b]/,
  /[\s\S]{3}/g,
  /\d*/gy,
  /[\u2028\u2029]/g,
  /^(?:\p{Lu}\p{Ll}+\s?)+$/u,
];
for (let i = 0; i < UNICODE_CASES.length; i++) runCase(i, UNICODE_CASES[i]!);
