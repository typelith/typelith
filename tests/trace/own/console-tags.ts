// Symbol.toStringTag: console.log shows it beside the name of the class, and the objects of the library have theirs.
class A { get [Symbol.toStringTag](): string { return "X"; } a = 1; }
class B { get [Symbol.toStringTag](): string { return "B"; } }
class C { [Symbol.toStringTag] = "own"; }
class M extends Map<string, number> { get [Symbol.toStringTag](): string { return "T"; } }
console.log(new A(), new B(), new C(), { get [Symbol.toStringTag]() { return "L"; } }, new M(), { x: { [Symbol.toStringTag]: "deep", q: 1 } });
console.log({ a: { b: { c: new A() } } }, { a: { b: { c: [1].values() } } });
const str = (v: unknown): string => Object.prototype.toString.call(v);
const m = new Map([["a", 1]]), s = new Set([1]);
console.log(str([1].values()), str(m.keys()), str(s.values()), str("a"[Symbol.iterator]()), str("a".matchAll(/a/g)), str((function* () { yield 1; })()), str((async function* () { yield 1; })()), str([1].values().map((x) => x)), str(new Uint8Array(1).keys()));
console.log(Object.keys([1].values().map((x) => x)), JSON.stringify([1].values().take(1)));
console.log(str(new Headers()), str(new URL("http://a/")), str(new WeakRef({})), str(new AbortController()), str(new Blob([])), str(new URLSearchParams()), str(new ArrayBuffer(1)), str(new DataView(new ArrayBuffer(1))), str(new Event("x")), str(new TextEncoder()));

const rs = new ReadableStream(), ws = new WritableStream(), ts = new TransformStream();
for (const v of [rs, ws, ts, rs.getReader(), ws.getWriter(), new Response("a"), new Request("http://a/"), new MessageEvent("m", { data: "" }), new CustomEvent("c"), new Event("e"), new EventTarget(), new CompressionStream("gzip"),
  new DecompressionStream("gzip"), new TextEncoder(), new TextDecoder(), new TextEncoderStream(), new TextDecoderStream(), new Intl.PluralRules("en"), new Intl.NumberFormat("en"), new Intl.DateTimeFormat("en"),
  new Intl.RelativeTimeFormat("en"), new Intl.Collator("en"), new Intl.ListFormat("en"), new Intl.Segmenter("en"), new FormData(), new Error("x"), new Date(0), /a/, Promise.resolve(1), new Map(), new WeakSet()]) console.log(str(v));
class E extends EventTarget { a = 1; } class V extends Event {} class Day extends Date {}
console.log(new E(), str(new E()), str(new V("x")), new EventTarget(), new Day(0), String(new E()));
// a tag that says where the class is, too
class Q { get [Symbol.toStringTag](): string { return "x.y.Q"; } }
class R { get [Symbol.toStringTag](): string { return ".R"; } }
class S { get [Symbol.toStringTag](): string { return "xS"; } }
class P extends Map<string, number> { get [Symbol.toStringTag](): string { return "x.P"; } }
class F extends Intl.NumberFormat { q = 1; }
console.log(new Q(), new R(), new S(), new P([["a", 1]]), new P(), { a: { b: { c: new P([["a", 1]]) } } }, new F("en"), new Intl.NumberFormat("en"), { a: { b: { c: new Q() } } });
