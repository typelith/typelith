// @deviation: R12 — ECMA-262 FromBase64 returns as soon as a complete chunk fills maxLength (step 10.12.5) and stops a partial chunk that cannot fit at its next character (10.9), never looking at the rest of the input; Node 26.12.1 (V8) reads and validates the whole chunk first, so it throws a SyntaxError or reads trailing whitespace.
// setFromBase64 into a target that the first chunk(s) fill exactly. .expected is Node 26.12.1; .dev.expected is the spec result
// (lith), e.g. new Uint8Array(3).setFromBase64("YWFh!") is { read: 4, written: 3 } in the spec and a SyntaxError in Node.
function show(t: Uint8Array): string { return t.length + ":[" + Array.from(t).join(",") + "]"; }
function into(n: number, f: (target: Uint8Array) => { read: number; written: number }): string {
  const target = new Uint8Array(n).fill(0xee);
  try {
    const r = f(target);
    return "read=" + r.read + " written=" + r.written + " " + show(target);
  } catch (e) {
    return "throws " + (e as Error).name + " " + show(target);
  }
}
const sets: [number, string][] = [
  [3, "YWFh!"], [3, "YWFh  !"], [3, "YWFh="], [3, "YWFhY"], [3, "Zm9v Z"], [3, "Zm9v YQ"], [3, "Zm9v="], [3, "Zm9v ="], [3, "Zm9vZ"], [3, "Zm9v  "],
  [3, "YWFh$$$$"], [6, "YWFhYmJi!"], [2, "YWE=!"], [1, "Zm9v"],
];
for (const [n, s] of sets) {
  for (const last of ["loose", "strict", "stop-before-partial"] as const) {
    console.log("set", n, JSON.stringify(s), last, into(n, (t) => t.setFromBase64(s, { lastChunkHandling: last })));
  }
}
