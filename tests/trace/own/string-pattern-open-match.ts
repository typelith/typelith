// String.prototype.match / search / matchAll take a pattern that is not statically a string or a RegExp (a type parameter, a union, a property typed by one): only the run-time instanceof decides.
function f<P extends string | RegExp>(s: string, p: P): string | undefined { return s.match(p)?.[0]; }
function g(s: string, p: string | RegExp): number { return s.search(p); }
function h<P extends string | RegExp>(s: string, p: P): number { return s.search(p); }
function m<P extends string | RegExp>(s: string, p: P): number { return [...s.matchAll(p as RegExp)].length; }
console.log(f("abc", "b"), f("abc", /c/));
console.log(g("abc", "c"), g("abc", /b/), h("abc", "c"), h("abc", /b/));
console.log(m("abab", /b/g));
function k(s: string, p: unknown): string | undefined { return s.match(p as string | RegExp)?.[0]; }
console.log(k("xyz", "y"), k("xyz", /z/));
type Pat = string | RegExp;
interface Holder<T extends Pat> { pat: T }
function viaHolder<T extends Pat>(s: string, h: Holder<T>): number { return s.search(h.pat); }
console.log(viaHolder("hello", { pat: "ll" }), viaHolder("hello", { pat: /o/ }));
const rx: RegExp = /e/;
console.log("hello".search(rx), "hello".match(rx)?.index);
