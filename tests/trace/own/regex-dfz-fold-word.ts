// @deviation: #60 — regress 0.12.0 legacy /i (including (?i:...)) folds ſ and K in \w, \W and \b and uses Unicode simple folding for backreferences.
// Keep Node 26.12.1 output as the oracle until the upstream fix ships.

function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let s = JSON.stringify([...m]) + "@" + m.index;
  if (m.groups !== undefined) s += " g" + JSON.stringify(m.groups);
  return s;
}

// 1. \w / \W / \b under non-/u /i must not fold ſ (\u017f) or K (\u212a) (regress #216).
for (const [pat, flags, input] of [
  ["\\w+", "i", "a\u017fb\u212ac!"],
  ["\\w+", "gi", "sS\u017f"],
  ["\\W+", "i", "sS\u017f"],
  ["\\W+", "i", "a\u017fb\u212ac!"],
  ["\\b\\w+\\b", "i", "a\u017fb\u212ac!"],
  ["(?i:\\w)+", "", "a\u017fb\u212ac!"],
  ["(?i:\\W)+", "", "a\u017fb\u212ac!"],
  ["\\w+", "iu", "a\u017fb\u212ac!"],
  ["\\W+", "iu", "sS\u017f"],
  ["(?:\\W?K*?){1,2}?", "gi", "k\u212a!"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log(pat + "/" + flags, show(re.exec(input)), JSON.stringify(input.match(re)), JSON.stringify(input.split(re)));
}

// 2. Singleton legacy fold classes in backreferences under non-/u /i (regress #216).
for (const [pat, flags, input] of [
  ["(\u1f80)\\1", "i", "\u1f80\u1f88"],
  ["(\u1f80)\\1", "i", "\u1f80\u1f80"],
  ["(\u1f80)\\1", "iu", "\u1f80\u1f88"],
  ["(\u1fb3)\\1", "i", "\u1fb3\u1fbc"],
  ["(\u1fb3)\\1", "iu", "\u1fb3\u1fbc"],
  ["(\u017f)\\1", "i", "\u017fs"],
  ["(\u017f)\\1", "i", "\u017f\u017f"],
  ["(\u017f)\\1", "iu", "\u017fs"],
  ["(\u212a)\\1", "i", "\u212ak"],
  ["(\u212a)\\1", "iu", "\u212ak"],
  ["(\u00df)\\1", "i", "\u00df\u1e9e"],
  ["(\u00df)\\1", "iu", "\u00df\u1e9e"],
  ["(a)\\1", "i", "aA"],
] as const) {
  const re = new RegExp(pat, flags);
  console.log("ref", pat + "/" + flags, show(re.exec(input)));
}
