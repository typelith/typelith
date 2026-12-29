// Lookbehind + capture + backreference regressions (fuzz-mir seed 213 + ECMA-262 lookbehind variants).
// Covers: negative/positive lookbehind, backrefs inside/outside lookbehind, right-to-left capture order,
// quantified capture reset per iteration, lazy/greedy quantifiers, nested lookaround, mutual recursion,
// and flag combinations (with/without g, i, u).

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  return JSON.stringify([...m]) + "@" + m.index;
}

function execAll(re: RegExp, s: string): string {
  re.lastIndex = 0;
  const out: unknown[] = [];
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(s)) !== null && n++ < 20) {
    out.push([m.index, [...m], re.lastIndex]);
    if (!re.global && !re.sticky) break;
    if (m[0] === "") re.lastIndex += re.unicode && (s.codePointAt(re.lastIndex) ?? 0) > 0xffff ? 2 : 1;
  }
  return JSON.stringify(out);
}

// 1. Seed 213 pattern: negative lookbehind with quantified capture, lazy ??, lazy \w{1,3}?, and \1?
const seed213 = "(?<!\\d$|([\\s\\S]??[abc]{2}){1,3}\\w{1,3}?\\1?)";
for (const flags of ["giu", "gu", "gi", "g"]) {
  const re = new RegExp(seed213, flags);
  for (const s of ["\ncx_A", "a_1xébcbx", "a_1xébcb", " .x", "\n\nx", " ", "abcb1", "a_1xé😀"]) {
    const all = [...s.matchAll(re)].map((m) => [m.index, ...m]);
    console.log("s213", flags, JSON.stringify(s), JSON.stringify(all), execAll(re, s));
  }
}

// 2. Positive lookbehind counterpart of seed 213 (captures observable on match)
for (const flags of ["giu", "gu", "gi", "g"]) {
  const re = new RegExp("(?<=([\\s\\S]??[abc]{2}){1,3}\\w{1,3}?\\1?)", flags);
  for (const s of ["a_1xébcbx", "abcbab", "BCBc"]) {
    console.log("pos213", flags, JSON.stringify(s), execAll(re, s));
  }
}

// 3. Backreferences inside positive lookbehind (right-to-left matching order)
for (const [pat, flags, s] of [
  ["(?<=\\1(\\w))d", "i", "abcCd"],
  ["(?<=\\1(\\w))d", "iu", "abcCd"],
  ["(?<=\\1(\\w))d", "", "abcCd"],
  ["(?<=\\1([abx]))d", "", "abxxd"],
  ["(?<=\\1(\\w+))c", "", "ababc"],
  ["(?<=\\1(\\w+))c", "", "ababbc"],
  ["(?<=\\1(\\w+))c", "", "ababdc"],
  ["(?<=(\\w+)\\1)c", "", "ababc"],
  ["(?<=\\1(\\w))d", "iu", "ab\u017fSd"],
  ["(?<=\\1(\\w))d", "u", "ab\u017fSd"],
] as const) {
  console.log("lb-in", pat, flags, s, show(new RegExp(pat, flags).exec(s)));
}

// 4. Negative lookbehind with captures and backreferences (captures must stay undefined)
for (const [pat, flags, s] of [
  ["(?<!(^|[ab]))\\w{2}", "", "abcdef"],
  ["(?<!\\1(\\w))d", "i", "abcCd"],
  ["(?<!\\1(\\w))d", "i", "abxyd"],
  ["(?<!(a))b\\1", "", "xb"],
  ["(?<!(a))b\\1", "", "ab"],
  ["(?<!([abc]{2}){1,3}\\w{1,3}?\\1?)x", "giu", "bcbx"],
  ["(?<!([abc]{2}){1,3}\\w{1,3}?\\1?)x", "giu", "zzzx"],
] as const) {
  console.log("lb-neg", pat, flags, s, show(new RegExp(pat, flags).exec(s)));
}

// 5. Backreference inside lookbehind referring to capture outside, and outside referring to inside
for (const [pat, flags, s] of [
  ["(.)(?<=(\\1\\1))", "", "abb"],
  ["(.)(?<=(\\1\\1))", "i", "abB"],
  ["(.)(?<=(\\1\\1))", "iu", "abB"],
  ["((\\w)\\w)(?<=\\1\\2\\1)", "i", "aabAaBa"],
  ["(\\w(\\w))(?<=\\1\\2\\1)", "i", "aabAaBa"],
  ["(?<=(\\w))(\\w+)(?=\\1)", "", "xfoox"],
  ["(?<=(.))(\\w+)(?=\\1)", "", "  'foo'  "],
  ["(?<=(.))(\\w+)(?=\\1)", "", "  .foo\"  "],
  ["(\\w)(?<!\\1\\1)", "g", "aabbc"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("lb-io", pat, flags, s, flags.includes("g") ? execAll(re, s) : show(re.exec(s)));
}

// 6. Quantified captures inside lookbehind: greedy vs lazy, per-iteration reset
for (const [pat, flags, s] of [
  ["(?<=(\\w){3})def", "", "abcdef"],
  ["(?<=(\\w){1,3})def", "", "abcdef"],
  ["(?<=(\\w){1,3}?)def", "", "abcdef"],
  ["(?<=(?:(a)|(b)){2})x", "", "abx"],
  ["(?<=(?:(a)|(b)){2})x", "", "bax"],
  ["(?<=(?:(a)|(b)){1,2}?)x", "", "abx"],
  ["(?<=(b+))c", "", "abbbbbbc"],
  ["(?<=(b+?))c", "", "abbbbbbc"],
  ["(?<=((?:b\\d{2})+))c", "", "ab12b23b34c"],
] as const) {
  console.log("lb-q", pat, flags, s, show(new RegExp(pat, flags).exec(s)));
}

// 7. Nested lookaround & mutual recursive backreferences inside lookbehind
for (const [pat, flags, s] of [
  ["(?<=a(?!b)\\w)c", "", "axc"],
  ["(?<=a(?=([^a]{2})d)\\w{3})\\w\\w", "", "abcdef"],
  ["(?<=a(?=([bc]{2}(?<!a{2}))d)\\w{3})\\w\\w", "", "abcdef"],
  ["(?<=a(?=([bc]{2}(?<!a*))d)\\w{3})\\w\\w", "", "abcdef"],
  ["(?<=a(.\\2)b(\\1)).{4}", "", "aabcacbc"],
  ["(?<=a(\\2)b(..\\1))b", "", "aacbacb"],
  ["(?<=(?:\\1b)(aa)).", "", "aabaax"],
  ["(?<=(?:\\1|b)(aa)).", "", "aaaax"],
] as const) {
  console.log("lb-nest", pat, flags, s, show(new RegExp(pat, flags).exec(s)));
}
