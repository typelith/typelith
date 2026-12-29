// @deviation: #60 — regress 0.12.0 legacy /i misfolds ſ, K and ı in literals and ranges and excludes s/S and k/K from [^\W\d].
// Keep Node 26.12.1 output as the oracle until the upstream fix ships.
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
  /abc/i,
  /ABC/gi,
  /[a-z]+/gi,
  /[^a-z]+/gi,
  /straße/i,
  /STRASSE/i,
  /ß/iu,
  /ẞ/iu,
  /ẞ/i,
  /s/gi,
  /s/giu,
  /k/gi,
  /k/giu,
  /[k-l]/giu,
  /\u212a/i,
  /σ/gi,
  /Σ/giu,
  /ς/giu,
  /[σ]/gi,
  /i/gi,
  /I/giu,
  /ı/giu,
  /İ/giu,
  /ꭰ/giu,
  /Ꭰ/gi,
  /[Ꭰ-Ꮳ]/giu,
  /ǅ/giu,
  /ǆ/gi,
  /ﬅ/giu,
  /ﬆ/gi,
  /é/gi,
  /[à-ÿ]+/gi,
  /\w+/giu,
  /\b\w/giu,
  /[^\W\d]+/gi,
  /(a)\1/gi,
  /(σ)\1/iu,
  /ω/gi,
  /[Ͱ-Ͽ]+/giu,
  /\p{Lu}/giu,
  /[\p{Ll}--[a-z]]/giv,
  /[\q{ss}ß]/giv,
];
for (let i = 0; i < CASES.length; i++) runCase(i, CASES[i]!);
