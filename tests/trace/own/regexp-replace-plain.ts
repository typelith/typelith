// Plain replacements share lastIndex/empty-match semantics with substitution and callback paths.
const patterns = [/(a)|(b)/g, /(?<x>a)|(?<y>b)/g, /(a)\1/gi, /(?:)/g, /(?:)/gu,
  /(?:)/gv, /a*/gy, /a/y, /a/g, /a/, /(?<=\$)\d+/g, /\b\w+/g];
for (const re of patterns) {
  console.log(re.source, re.flags);
  for (const s of ["", "ab aa ba", "😀a𐐀b", "$12 34 $0", "none"]) {
    for (const start of [-1, 0, 1.8, 50, NaN, Infinity]) {
      for (const rep of ["", "#", "😀中", "x".repeat(90), "$&", "$1:$2:$$:$`: $'", "$<x>:$<y>:$<missing>"]) {
        re.lastIndex = start;
        console.log(JSON.stringify(s.replace(re, rep)), re.lastIndex);
      }
    }
    if (re.global) {
      re.lastIndex = 9;
      console.log(s.replaceAll(re, "#"), re.lastIndex);
    }
  }
}
// Reentrancy still uses private capture snapshots; mutations persist after global replacement.
const outer = /(a)|(b)/g;
console.log("a b a".replace(outer, (m: string, a: unknown, b: unknown, pos: unknown) => {
  /(?<=x)(z)/.exec("xz");
  outer.lastIndex = 41;
  return m + ":" + a + ":" + b + ":" + pos;
}), outer.lastIndex);
