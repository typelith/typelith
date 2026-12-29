// A call through a structural member that arrays also have (`join`) carries more arguments than Array.prototype.join
// takes: the array arm ignores the extra ones, as JS does; the object arm gets them all. Every argument is evaluated once.
interface Host { readonly join: (...parts: string[]) => string; readonly sep: string }
function joinTwo(h: Pick<Host, "join">, a: string, b: string): string { return h.join(a, b); }
let evaluated = 0;
function arg(s: string): string { evaluated++; return s; }
function joinThree(h: { join(...parts: string[]): string }): string { return h.join(arg("x"), arg("y"), arg("z")); }
const host: Host = { join: (...parts: string[]): string => parts.join("/"), sep: "/" };
console.log(joinTwo(host, "a", "b"), joinTwo(["p", "q"], "-", "ignored"));
console.log(joinThree(host), joinThree(["m", "n"]), evaluated);
