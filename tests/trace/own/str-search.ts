// indexOf, lastIndexOf, includes, startsWith, endsWith.
const s = "the cat sat on the mat";
console.log(s.indexOf("the"), s.indexOf("the", 1), s.indexOf("dog"), s.indexOf(""), s.indexOf("", 100));
console.log(s.lastIndexOf("the"), s.lastIndexOf("at"), s.lastIndexOf("at", 10), s.lastIndexOf("zz"));
console.log(s.includes("sat"), s.includes("sad"), s.includes("cat", 5), s.includes(""));
console.log(s.startsWith("the"), s.startsWith("cat"), s.startsWith("cat", 4), s.startsWith(""));
console.log(s.endsWith("mat"), s.endsWith("on"), s.endsWith("on", 14), s.endsWith(""));
let count = 0;
let pos = s.indexOf("at");
while (pos !== -1) {
  count++;
  pos = s.indexOf("at", pos + 1);
}
console.log(count);
