// String equality is by value, including strings built at runtime.
const a = "hello";
const b = "hel" + "lo";
let c = "";
for (const ch of ["h", "e", "l", "l", "o"]) c += ch;
console.log(a === b, a === c, b === c, a !== c);
console.log("abc".slice(1) === "bc", "ABC".toLowerCase() === "abc");
const xs = ["x", "y", "z"];
console.log(xs.indexOf("y"), xs.indexOf("q"), xs.includes("x" + ""));
function same(p: string, q: string): boolean {
  return p === q;
}
console.log(same("", ""), same("a", "A"), same(String(12), "12"));
