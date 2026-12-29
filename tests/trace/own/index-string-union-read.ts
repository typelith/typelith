// A constant index on a union of a string and an array / an object with numeric names reads through the
// property tables; the string rows do the same element read as `s[i]` on a string.
function g(x: string | string[]) { return x[0]; }
function h(x: string | { 0: string; 1?: string }) { return x[1]; }
function last(x: string | readonly string[] | { 2: string }): string | undefined { return x[2]; }
console.log(g("abc"), g(["q", "r"]), g("é!"), g("😀x")!.length);
console.log(h("xyz"), h({ 0: "w", 1: "v" }), h({ 0: "w" }), h("z"));
console.log(last("ab"), last("abcd"), last(["a", "b", "c"]), last({ 2: "two" }), last("ä€😀"));
const names: (string | string[])[] = ["first", ["x", "y"], "z"];
for (const n of names) console.log(JSON.stringify(g(n)));
interface Pair { 0: number; 1: number }
function second(p: Pair | string): number | string { return p[1]; }
console.log(second({ 0: 1, 1: 2 }), second("hi"));
