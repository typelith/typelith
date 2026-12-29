// @deviation: #60 — regress 0.12.0 lets a backreference under the u or v flag match the first half of a surrogate pair.
function show(pattern: string, flags: string, input: string): void {
  try {
    const m = new RegExp(pattern, flags).exec(input);
    console.log(pattern, flags, m === null ? "null" : m.index + " " + JSON.stringify(m));
  } catch (e) {
    console.log(pattern, flags, e instanceof Error ? e.name : typeof e);
  }
}
const half = "\ud83d";
for (const flags of ["u", "v"]) {
  show("(.)\\1", flags, half + "\ud83d\ude00");
  show("(\\ud83d)\\1", flags, half + half + "\ude00");
}
