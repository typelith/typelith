// Scoped ignoreCase must fold like /i without changing the outer flags.
const longS = /(?i:[\u017f])/u;
console.log(longS.flags, longS.ignoreCase, longS.test("s"), longS.test("S"));
console.log(/(?i:k)/u.test("K"), /(?i:k)/u.test("\u212a"), /(?i:k)/.test("\u212a"));
console.log(/(?mi-s:[\u212a])(?-i:s)/v.test("ks"), /(?mi-s:[\u212a])(?-i:s)/v.test("kS"));
const sticky = /(?i:(?=[\u017f]))/uy;
sticky.lastIndex = 1;
console.log(sticky.test("xs"), sticky.lastIndex);
console.log(sticky.test("xx"), sticky.lastIndex);
