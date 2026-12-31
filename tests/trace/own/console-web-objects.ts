// console.log of the objects of the Web that hold something.
class H extends Headers { z = 1; } console.log(new H({ a: "b" }), { a: { b: { c: new Headers({ a: "b" }) } } }, { a: { b: new Headers({ a: "b" }) } });
const h = new Headers({ a: "b" }); (h as unknown as Record<string, unknown>)["x"] = 1; console.log(h);
console.log(new URLSearchParams("a=1&a=2&b=c"), new URLSearchParams(), { p: new URLSearchParams("a=1").entries() }, { u: { v: { w: new URL("http://a/") } } });
const f = new FormData(); f.append("a", "1"); f.append("a", "2"); console.log(f, new FormData());
console.log(new File(["x"], "n.txt", { lastModified: 5, type: "text/plain" }), AbortSignal.abort(1), { s: new AbortController() });
console.log([new URL("http://u:p@h:8/p?q=1#z")]);
const n = <T>(x: T): unknown => ({ a: { b: { c: x } } });
console.log(n(new AbortController()), n(new AbortController().signal), n(new Blob([])), n(new File([], "a", { lastModified: 1 })), n(new FormData()), n(f), n(new URLSearchParams("a=1")), n(new URLSearchParams("a=1").keys()), n(new URLSearchParams()), n(new Headers()));
console.log(String(new Headers()), `${new Blob([])}`);
console.log(new Headers({ a: "b", "x-y": "z" }), new Headers(), new URL("http://a/b?c#d"));
console.log({ h: new Headers({ a: "b" }), i: [1].values() }, new EventTarget(), new Blob(["x"]), new WeakRef({ a: 1 }));
class Own extends EventTarget { a = 1; }
console.log(new Own(), n(new Own()));
