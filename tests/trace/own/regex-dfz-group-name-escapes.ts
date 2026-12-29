// \u{...} escapes inside group names (?<...>) and \k<...> without /u (lith legacy_escapes adapter).

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let s = JSON.stringify([...m]) + "@" + m.index;
  if (m.groups !== undefined) s += " g" + JSON.stringify(m.groups);
  return s;
}

for (const [pat, flags, input] of [
  ["(?<\\u{61}>x)", "", "x"],
  ["(?<\\u{61}>x)\\k<\\u{61}>", "", "xx"],
  ["(?<\\u0061>x)", "", "x"],
  ["\\u{61}", "", "u".repeat(61)],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("name", pat + "/" + flags, show(re.exec(input)));
}

// Without /u a surrogate \uHHHH escape is one code unit, never half of a pair (regress 0.12 parse.rs:1796 joins them).
function units(pat: string, flags: string, input: string): string {
  try {
    const re = new RegExp(pat, flags);
    return JSON.stringify([re.source, re.flags, input.match(re), input.split(re)]);
  } catch (e) {
    return e instanceof Error ? e.name : "?";
  }
}
for (const [pat, flags, input] of [
  ["[\\ud83d\\ude00]", "g", "\u{1f600}"],
  ["[^\\ud83d\\ude00]", "g", "\u{1f600}a"],
  ["\\ud83d\\ude00+", "", "\ud83d\ude00\ude00"],
  ["\\ud83d\\ude00?x", "", "\ud83dx"],
  ["\\ud83d\\ude00{2}", "y", "\ud83d\ude00\ude00"],
  ["[\\ud83d-\\ude00]+", "i", "a\ud83d\ude00b"],
  ["(?<=\\ud83d\\ude00)x", "", "\u{1f600}x"],
  ["(?<!\\ude00)x", "", "\u{1f600}x"],
  ["\\\\ud83d\\\\ude00", "", "\\ud83d\\ude00"],
  ["\\\\\\ud83d\\ude00", "", "\\\u{1f600}"],
  ["(?<\\ud835\\udc9c>x)\\k<\\ud835\\udc9c>", "", "xx"],
  ["\\k<\\ud83d\\ude00>", "g", "k<\u{1f600}>"],
  ["\\k<[\\u{2}]", "g", "k<uu{2"],
  ["\\ud83d\\ude00", "u", "\ud83d\ude00\ude00"],
  ["[\\ud83d\\ude00]", "u", "\u{1f600}\ude00"],
  ["[\\ud83d\\ude00", "", "x"],
  ["(?<\\ud800>x)", "", "x"],
  ["\\ud83d{2,1}", "", "x"],
] as const) {
  console.log("units", pat + "/" + flags, units(pat, flags, input));
}
console.log("literal", JSON.stringify("\u{1f600}".match(/[\ud83d\ude00]/g)), /[\ud83d\ude00]/.source);
