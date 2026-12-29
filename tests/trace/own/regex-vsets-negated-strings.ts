// @deviation: #60 — regress 0.12.0 handles strings in classes of the v flag differently: a negated class takes \q alternatives, [\q{}] does not match the empty string, and a negated class that subtracts nothing from \p{RGI_Emoji} is refused.
function show(pattern: string, flags: string, input: string): void {
  try {
    const m = new RegExp(pattern, flags).exec(input);
    console.log(pattern, flags, m === null ? "null" : m.index + " " + JSON.stringify(m));
  } catch (e) {
    console.log(pattern, flags, e instanceof Error ? e.name : typeof e);
  }
}
for (const pattern of ["[^\\q{a|b}]", "[^\\q{ab}]", "[^\\q{}]", "[^[\\q{ab}--\\q{ab}]]", "[\\q{}]", "[^\\p{RGI_Emoji}&&\\p{L}]"]) show(pattern, "v", "a-b");
