// ECMA-262 §22.2.1 / Annex B.1.2: assertions take no quantifier, except lookaheads without u / v.
// Pure syntax validation in lith-runtime's scan layer; escapes (\\b) and character classes ([\b]) are skipped.
const patterns: string[] = [
  "\\b*", "\\B+", "\\b?", "\\B{2}", "a\\b{1,3}", "\\b*?", "^*", "$+", "^{2}", "x|$?", "(?:^)?", "(\\b)*",
  "(?=a)*", "(?!a)?", "(?=a){2}", "(?<=a)*", "(?<!a)+", "(?<=a){1,2}",
  "\\\\b*", "[\\b]*", "[\\]*]+", "\\b{a}", "^{,2}", "\\p{L}+", "a{2}?", "(?<n>a)\\k<n>?",
];
for (const flags of ["", "u", "v", "gi"]) {
  const out: string[] = [];
  for (const p of patterns) {
    try {
      const re = new RegExp(p, flags);
      out.push(p + "=" + String(re.test("ab\\b{a}{,2}")));
    } catch (e) {
      out.push(p + "=" + (e instanceof SyntaxError ? "SyntaxError" : "other"));
    }
  }
  console.log(JSON.stringify(flags), out.join(" "));
}
