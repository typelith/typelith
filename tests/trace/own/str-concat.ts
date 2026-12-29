// String concatenation and explicit number conversion.
const a = "foo";
const b = "bar";
console.log(a + b, a + " " + b, "" + a, a + "");
let s = "";
s += "x";
s += "yz";
s = s + s;
console.log(s, s.length);
const n = 42;
console.log("n=" + String(n), "f=" + String(1.5), "neg=" + String(-0.25), "b=" + String(true));
console.log("u=" + String(undefined), "nl=" + String(null), "nan=" + String(NaN));
const parts = ["a", "b", "c"];
let joined = "";
for (const p of parts) joined = joined + p + "-";
console.log(joined);
console.log("multi\nline", "tab\there", "quote\"s", 'single\'s', "back\\slash");
