// Scan guards must be necessary conditions, including at start/end and across surrogate pairs.
const text = "0".repeat(80) + " foo foo food foo 9x9 $12 34 $0 𐐀😀 ſſ KK _x x_\n";
const patterns = [
  /\b(\w+) \1\b/g, /\B\w+/g, /\b(ſ|k)+/giu, /\B(ſ|k)+/giu,
  /\b(?:)/g, /\B(?:)/gu, /\b(?:a|)/g,
  /(?<=\$)\d+/g, /(?<=x)9/g, /(?<=😀)\w+/gu,
  /(?<=\ud800)\w+/g, /(?<=\ud800)\w+/gu,
  /(?<=(\$))\d+/g, /(?<!\$)\d+/g, /(?<=\$|x)\d+/g,
  /(?<=)\d+/g, /(?=)\d+/g, /(?<=\$)(?<n>\d+)/g,
  /\b\w+/y, /(?<=\$)\d+/gy,
];
for (const re of patterns) {
  console.log(re.source, re.flags);
  for (const start of [0, 1, 79, 80, text.length, text.length + 1]) {
    re.lastIndex = start;
    console.log(JSON.stringify(re.exec(text)), re.lastIndex);
    re.lastIndex = start;
    console.log(re.test(text), re.lastIndex);
  }
  re.lastIndex = 7;
  console.log(JSON.stringify(text.match(re)), re.lastIndex);
  console.log(text.replace(re, "<$&:$1:$<n>>"), re.lastIndex);
  console.log(JSON.stringify(text.split(re, 12)), re.lastIndex);
}
const edges = [/(?<=x)a/g, /(?<=x)a/gu, /\b\w+/g, /\B\w+/g];
for (const re of edges) {
  for (const s of ["", "a", "xa", "xxa", "😀xa", "x😀a", "\ud800a", "\udc00xa"]) {
    re.lastIndex = 0;
    console.log(re.source, JSON.stringify(s), JSON.stringify(re.exec(s)), re.lastIndex);
  }
}
