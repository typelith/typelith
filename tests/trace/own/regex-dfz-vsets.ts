// Differential regex regressions (/v sets: [\b]/v, inline modifiers, nested negated sets, lookbehind).
// Minimized from 25,000-triple seeded differential run against Node 26.12.1.

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let s = JSON.stringify([...m]) + "@" + m.index;
  if (m.groups !== undefined) s += " g" + JSON.stringify(m.groups);
  return s;
}

// 1. [\b] inside /v character class is U+0008 backspace, not literal 'b' (regress 0.12 parse.rs:1323).
for (const [pat, flags, input] of [
  ["[\\b]", "v", "ab"],
  ["[\\b]", "v", "a\x08b"],
  ["[\\b]", "iv", "aB"],
  ["[\\b]", "iv", "a\x08b"],
  ["[\\q{\\b}]", "v", "a\x08b"],
  ["[\\q{\\b}]", "v", "ab"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("bs", pat + "/" + flags, show(re.exec(input)), re.test(input));
}

// 2. Inline modifiers (?i:...) / (?-i:...) on /v set operations.
for (const [pat, flags, input] of [
  ["(?i:[\\p{Ll}--[a-z]])", "gv", "\u017fsS\u212akK"],
  ["(?i:[\\p{Ll}--[a-z]])", "gv", "\u00df\u1e9essSS"],
  ["(?i:[^\\p{Ll}--[a-z]])", "gv", "\u017fsS\u212akK"],
  ["(?i:[^\\p{Ll}--[a-z]])", "gv", "a\u00df\u017f\u03c3\u03a3\u03c2a"],
  ["(?-i:[\\p{Ll}--[a-z]])", "giv", "\u017fsS\u00df\u1e9e"],
  ["(?-i:[\\p{Ll}&&[a-z]])", "giv", "aA\u017f"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("mod", pat + "/" + flags, JSON.stringify(input.match(re)));
}

// 3. Nested negated classes and nested set ops under /iv.
for (const [pat, flags, input] of [
  ["[[a-z]--[^a-c]]", "giv", "abcABCdD"],
  ["[[a-z]&&[^a-c]]", "giv", "abcABCdD\u017f\u212a"],
  ["[[a-z]--[^s]]", "giv", "\u017fsS\u212akK\u00df\u1e9e"],
  ["[[a-z]&&[^s]]", "giv", "\u017fsS\u212akKaA"],
  ["[a--[^a]]", "giv", "aAbB"],
  ["[[^a]--[b]]", "giv", "aAbBcC"],
  ["[[^a]&&[^b]]", "giv", "aAbBcC"],
  ["[a[^b]]", "giv", "aAbBcC"],
  ["[[\\p{Ll}--[a-z]]&&[\u00df-\u03ff]]", "giv", "a\u00df\u1e9e\u017f\u03c3\u03a3"],
  ["[^[a-z]--[aeiou]]", "giv", "aAbBcCeE"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("nest", pat + "/" + flags, JSON.stringify(input.match(re)), JSON.stringify(input.split(re)));
}

// 4. Lookbehind with /iv set operations.
for (const [pat, flags, input] of [
  ["(?<=[\\p{Ll}--[a-z]])a", "iv", "\u00dfa \u1e9ea sa \u017fa"],
  ["(?<![\\p{Ll}--[a-z]])a", "iv", "\u00dfa sa \u017fa"],
  ["s??(?<!(?m:[\\p{Ll}--[a-z]]))", "divy", "\u00df\u017fs"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("lb", pat + "/" + flags, show(re.exec(input)), JSON.stringify(input.replace(re, "[$&]")));
}

// 5. A /v class reserves a punctuator only when doubled (regress 0.12 parse.rs:1332 refused any two in a row).
function punct(pat: string, flags: string): string {
  try {
    const re = new RegExp(pat, flags);
    return JSON.stringify([re.source, re.flags, "a!.:?=*+#$^~`@&-\\{|bc".match(re)]);
  } catch (e) {
    return e instanceof Error ? e.name : "?";
  }
}
for (const pat of [
  "[!.]", "[^!.]", "[:.]", "[.:]", "[?=]", "[*+]", "[a!#]", "[^^.]", "[a^.]", "[$.]", "[\\\\!.]", "[\\q{!.|ab}]",
  "[\\p{L}--[!.]]", "[~`@]", "[[!.]--[.]]", "[&!a-z]", "[!-.]", "[\\!.]", "[[\\p{Ll}--[a-b]]!.]", "\\.*+",
  "[!!]", "[..]", "[^^^]", "[!!.]", "[.!!]", "[!..]", "[a&&&.]", "[a&&!.]", "[a--!.]", "[a-z&&[^!.]]", "[\\c!.]",
  "[\\q{!!}]", "[!.",
] as const) {
  console.log("punct", pat, punct(pat, "gv"), punct(pat, "giv"));
}
console.log("literal", JSON.stringify("a!.?".match(/[!.]/gv)), JSON.stringify("a?=b".match(/[^?=]/giv)), /[:.]/v.source);
