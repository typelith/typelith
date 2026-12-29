// constant `new RegExp(…)` patterns with raw line terminators. U+2028 / U+2029 (and \n / \r) in a pattern string
// are the characters themselves (ES2019 allows them raw in string literals); the front end's compile-time syntax check
// used to read them as the end of a regex literal (TSS1037, or a scanner crash for an escaped one).
const ls = new RegExp(" ");
const ps = new RegExp("[ ]", "g");
const pair = new RegExp("a b|c d", "u");
const range = new RegExp("[a- ]");
const escaped = new RegExp("\\ ");
const lf = new RegExp("x\ny");
console.log(ls.test("x y"), ls.test("x\ny"), ls.flags);
console.log(ps.test(" "), "a b ".replace(ps, "|"));
console.log(pair.test("a b"), pair.test("c d"), pair.test("a b"));
console.log(range.test(" "), range.test(" "));
console.log(escaped.test(" "), escaped.test("\\"));
console.log(lf.test("x\ny"), lf.test("xy"));
console.log("p q r".split(new RegExp("[  ]")).join(","));
