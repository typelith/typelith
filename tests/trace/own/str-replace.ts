// replaceAll with strings.
console.log("a-b-c".replaceAll("-", "+"), "aaaa".replaceAll("aa", "b"), "abc".replaceAll("x", "y"));
console.log("hello".replaceAll("", "_"), "".replaceAll("a", "b") === "", "ab".replaceAll("ab", ""));
console.log("".replaceAll("", "_"), "x".indexOf("", 5));
const template = "Dear NAME, your NAME tag is ready";
console.log(template.replaceAll("NAME", "Ann"));
function escape(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
console.log(escape("<a & b>"));
