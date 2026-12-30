// A method call on a union of a primitive (or an array) and a class: each value takes its own method.
class N {
  v = 1;
  toString(): string { return "Nstr"; }
  localeCompare(_s: string): number { return 0; }
  toFixed(d?: number): string { return `N${d}`; }
  slice(a: number): string { return `N.slice ${a}`; }
  get length() { return 42; }
}
class M extends N { override toString(): string { return "Mstr"; } }
class Plain {}

function str(x: number | N) { return x.toString(); }
console.log(str(new N()), str(1234.5), str(new M()));
function all(x: string | boolean | bigint | N) { return x.toString(); }
console.log(all("s"), all(true), all(5n), all(new M()));
function cmp(x: string | N) { return x.localeCompare("a"); }
console.log(cmp(new N()), cmp("b"));
function fixed(x: number | N | undefined) { return x?.toFixed(1); }
console.log(fixed(2.25), fixed(new N()), fixed(undefined));
function slice(x: string | number[] | N) { return String(x.slice(1)); }
console.log(slice("abc"), slice([1, 2, 3]), slice(new N()));
function len(x: string | number[] | N) { return x.length; }
console.log(len("abc"), len([1]), len(new N()));
function lit(x: 7 | "k" | N) { return x.toString(); }
console.log(lit(7), lit("k"), lit(new N()));
interface HasFixed { readonly tag: string; toFixed(d?: number): string }
function iface(x: number | HasFixed) { return x.toFixed(2); }
console.log(iface(1), iface({ tag: "t", toFixed: (d) => `o${d}` }));
function plain(x: number | Plain) { return x instanceof Plain ? "plain" : x.toFixed(); }
console.log(plain(3), plain(new Plain()));
function gen<T extends number | N>(x: T) { return x.toFixed(3); }
console.log(gen(1.5), gen(new N()));
function spread(x: string | N, args: [number]) { return x.slice(...args); }
console.log(spread("abc", [2]), spread(new N(), [2]));
function value(x: number | N) { const m = x.toString; return [typeof m, m.call(x)].join(); }
console.log(value(3), value(new N()));
const order: string[] = [];
function recv(): string | N { order.push("recv"); return "b"; }
function arg() { order.push("arg"); return "a"; }
console.log(recv().localeCompare(arg()), order.join());
