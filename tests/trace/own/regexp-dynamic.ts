function pattern(s: string): string { return s; }
const p = pattern("(?<word>[a-z]+)");
const flags = pattern("gi");
const a = new RegExp(p, flags);
console.log(a.source, a.flags, a.test("Hello"));
console.log(RegExp(pattern("a+"), pattern("i")).test("AA"));
console.log("a.b".search(pattern("\\.")));
console.log(JSON.stringify("a1b22".match(pattern("\\d+"))));
console.log([..."a1b22".matchAll(pattern("\\d+"))].map((m) => m[0]).join(","));
console.log(new RegExp(pattern("\\p{Script=Greek}+"), "u").test("αβ"));
for (const bad of ["[", "(", "*a"]) {
  try { new RegExp(pattern(bad)); console.log("missed"); }
  catch (e) { console.log(e instanceof SyntaxError); }
}
try { new RegExp(p, pattern("gg")); console.log("missed"); }
catch (e) { console.log(e instanceof SyntaxError); }
try { "abc".search(pattern("[")); console.log("missed"); }
catch (e) { console.log(e instanceof SyntaxError); }
function searchEither(re: string | RegExp): number { return "a1b2".search(re); }
const shared = /\d/g;
shared.lastIndex = 3;
console.log(searchEither(pattern("\\d")), searchEither(shared), shared.lastIndex);
const parts: [string, string] = ["a", "g"];
const spread = new RegExp(...parts);
console.log(spread.source, spread.flags);
