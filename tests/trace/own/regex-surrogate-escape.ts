// @deviation: #60 — regress 0.12.0 refuses or misreads a surrogate pair written as one \uXXXX and one \u{…} escape under the u or v flag.
function show(pattern: string, flags: string, input: string): void {
  try {
    const m = new RegExp(pattern, flags).exec(input);
    console.log(pattern, flags, m === null ? "null" : m.index + " " + JSON.stringify(m));
  } catch (e) {
    console.log(pattern, flags, e instanceof Error ? e.name : typeof e);
  }
}
for (const flags of ["u", "v"]) {
  show("\\ud83d\\u{de00}", flags, "\ud83d\ude00");
  show("[\\ud83d\\u{de00}]", flags, "abcd");
}
