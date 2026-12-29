// split and join.
console.log("a,b,c".split(",").length, "a,b,c".split(",").join("|"));
console.log("a,,b,".split(",").join("|"), "a,,b,".split(",").length);
console.log("abc".split("").join("-"), "".split(",").length, "".split("").length);
console.log("one  two".split(" ").length, "x".split("x").length);
console.log("a-b-c-d".split("-", 2).join("+"), "a-b".split("-", 0).length);
console.log("hello world foo".split(" o").join("_"), "aaa".split("aa").join("/"));
const csv = "name,age\nann,31\nbob,27";
const lines = csv.split("\n");
for (const line of lines) {
  const cols = line.split(",");
  console.log(cols.length, cols[0], cols[1]);
}
console.log([1, 2, 3].join(), [1, 2, 3].join(""), [].join("x"), ["a"].join(", "));
console.log([1.5, -0, NaN].join(" "));

console.log([null, "水", undefined, 17, ""].join("🐈"));
console.log(["水", "right", null, 3, "last"].join("|"), ["short", "水", ""].join(""));
