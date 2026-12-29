// Differential regex regressions (lookbehind group_names order, duplicate named group errors,
// and nested counting loop termination on Wide/sticky inputs — regress emit.rs:352 & #219).
// Minimized from 25,000-triple seeded differential run against Node 26.12.1.

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let s = JSON.stringify([...m]) + "@" + m.index;
  if (m.groups !== undefined) s += " g" + JSON.stringify(m.groups);
  const ind = (m as unknown as { indices?: (readonly [number, number] | undefined)[] & { groups?: Record<string, unknown> } }).indices;
  if (ind !== undefined) s += " d" + JSON.stringify([...ind]) + JSON.stringify(ind.groups);
  return s;
}

// 1. Capture group names inside lookbehind must follow capture-ID order (regress emit.rs:352).
for (const [pat, flags, input] of [
  ["(?<=(a)(?<b>c))d", "d", "acd"],
  ["(?<=(?<a>\\w+)-(?<b>\\d+))!", "d", "ab-12!"],
  ["(?<=(?<a>x)?(?<b>y))z", "d", "yz"],
  ["(?<=(?<a>x)?(?<b>y))z", "d", "xyz"],
  ["(\\p{Ll}?)(?<=(?<a>\\d))", "du", "a1"],
  ["(?<=(\u0131*?|\\r{1,3}\\1{0,2}B*?){0,2}(?<a>b*?)?)", "iy", "\r"],
] as const) {
  const re = new RegExp(pat, flags);
  if (flags.includes("y")) re.lastIndex = 1;
  console.log("lb-grp", pat + "/" + flags, show(re.exec(input)));
}

// 2. Duplicate named capturing groups: SyntaxError in same sequence / lookaround / nested,
// allowed only in distinct alternation branches.
for (const [pat, flags] of [
  ["(?<a>x)(?<a>y)", ""],
  ["(?<!(?<a>x))(?<a>y)", ""],
  ["(?=(?<a>x))(?<a>y)", ""],
  ["(?<a>(?<a>x))", ""],
  ["(?<a>x)(?:(?<b>y)|(?<a>z))", ""],
  ["(?<a>x)|(?<a>y)", "d"],
  ["(?<a>x)(?<b>1)|(?<b>2)(?<a>y)", "d"],
  ["((?<a>x)|(?<a>y))+", "d"],
] as const) {
  try {
    const re = new RegExp(pat, flags);
    console.log("dup-ok", pat, show(re.exec("x1")), show(re.exec("2y")), show(re.exec("xy")));
  } catch (e) {
    console.log("dup-err", pat, e instanceof SyntaxError);
  }
}

// 3. Nested counting loops on Wide UTF-16 and sticky ASCII (regress #219 ClassicalBacktrack hang).
for (const [pat, flags, input] of [
  ["((k?){1,2}?){0,2}\\t", "v", "kK\u212a"],
  ["(?m:(\\p{Ll}?){1,2}?){0,2}\\t|(?<a>(?:c+|_+\\2*){0,2}s{1}|k{0,2}0){0,2}", "v", "kK\u212a"],
  ["(i*?(?ims:\\p{L}{0,2}\\1{0,2}?)?){0,2}(?-m:(\\2{2}\\1+?\\t{0}){0,2}(?:\\s{0,2}?\\1{2}))\\2*", "gvy", "\ud83d\ude00a\ud83d\ude00b"],
  ["(?<a>(?:\u{10428}*\\u00731|\\w?){0,2}){0,2}(?<=\u03a3{2}\uab70+?)\u03c3*?", "dgimsuy", "aba"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("loop", flags, show(re.exec(input)), JSON.stringify(input.split(re)));
}
