// isDeepStrictEqual / assert.deepStrictEqual on built-ins that have no own enumerable keys: two distinct Promise,
// WeakMap or WeakSet are NEVER equal (they must not fall into the "no keys => equal" path), the same instance is; URL compares
// by href; Number / String / Boolean wrapper objects are outside the subset (`new Number(1)` is rejected by the front end, TS7009), so they need no rule; classes compare by constructor name (the static object model has no prototype objects: Object.create / getPrototypeOf are outside the
// subset, so null-prototype objects and same-name classes cannot be built).
import { isDeepStrictEqual as eq } from "lith:cli";
import { deepStrictEqual } from "lith:test";
function pair(label: string, a: unknown, b: unknown): void {
  let accepted = false;
  try { deepStrictEqual(a, b); accepted = true; } catch {}
  console.log(label, eq(a, b), eq(b, a), accepted);
}
const p = Promise.resolve(1);
pair("promise same", p, p);
pair("promise distinct", Promise.resolve(1), Promise.resolve(1));
const wm = new WeakMap<object, number>(), ws = new WeakSet<object>();
pair("weakmap same", wm, wm);
pair("weakmap distinct", new WeakMap<object, number>(), new WeakMap<object, number>());
pair("weakset same", ws, ws);
pair("weakset distinct", new WeakSet<object>(), new WeakSet<object>());
pair("promise vs weakmap", Promise.resolve(1), new WeakMap<object, number>());
pair("url equal", new URL("http://example.com/a?x=1#h"), new URL("http://example.com/a?x=1#h"));
pair("url path", new URL("http://example.com/a"), new URL("http://example.com/b"));
pair("url query", new URL("http://example.com/a?x=1"), new URL("http://example.com/a?x=2"));
pair("url vs object", new URL("http://example.com/a"), {});
class A { x = 1; }
class B { x = 1; }
pair("class vs class", new A(), new B());
pair("class same", new A(), new A());
pair("class vs plain", new A(), { x: 1 });
// what Node tells apart between two of the same platform class
pair("blob size", new Blob(["a"]), new Blob(["bb"]));
pair("blob type", new Blob(["a"]), new Blob(["a"], { type: "t/x" }));
pair("blob bytes", new Blob(["a"]), new Blob(["b"]));
pair("file name", new File(["a"], "x", { lastModified: 1 }), new File(["a"], "y", { lastModified: 1 }));
pair("signal aborted", new AbortController().signal, AbortSignal.abort());
pair("headers", new Headers({ a: "1" }), new Headers({ a: "2" }));
pair("params", new URLSearchParams("a=1"), new URLSearchParams("a=2"));
pair("request", new Request("http://a/x"), new Request("http://a/y"));
pair("response", new Response("a"), new Response("b", { status: 404 }));
