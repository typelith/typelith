// @deviation: #1 — A checked cast to a one-element tuple has a length requirement.
function asOne(v: unknown): readonly [number] { return v as readonly [number]; }
try { console.log("accepted length", asOne([]).length); }
catch (e) { console.log(e instanceof TypeError); }
function optional(v: unknown): readonly [1, true?, "end"?] {
  return v as readonly [1, true?, "end"?];
}
function tail(v: unknown): readonly [1, ...string[]] { return v as readonly [1, ...string[]]; }
function checked(f: () => unknown): void {
  try { console.log("accepted", f()); }
  catch (e) { console.log(e instanceof TypeError); }
}
checked(() => optional([1, false]).length);
checked(() => optional([1, true, "end", "extra"]).length);
checked(() => tail([1, "ok", false]).length);
checked(() => optional([1]).length);
checked(() => optional([1, undefined, "end"]).length);
checked(() => tail([1, "a", "b"]).length);
