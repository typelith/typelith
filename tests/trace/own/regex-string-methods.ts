const re = new RegExp("(a)|(b)", "g");
console.log(JSON.stringify("zab".match(re)), re.lastIndex);
re.lastIndex = 1;
console.log("zba".search(re), re.lastIndex);
for (const match of "zab".matchAll(re)) {
  console.log(match[0], match.index, match[1], match[2]);
}
console.log(re.lastIndex);
console.log("ab".replace(re, (...args: unknown[]): string => {
  /x/.test("x");
  return String(args[1]) + ":" + String(args[3]);
}));
console.log("aba".replaceAll(re, "[$&]"));
console.log(JSON.stringify("a,b;c".split(/([,;])/)));
console.log(JSON.stringify("😀a".split(/(?:)/u)));
