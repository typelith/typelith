// A program does not see the members that the classes of the library keep for themselves.
type Loose = Record<string, unknown>;
const names = ["__state", "__value", "__handled", "__first", "__settled", "__clone", "__retain", "__stream", "__queue", "__list", "__signal", "__stateOf",
  "__hasAbortListener", "state", "value", "step", "inner", "kind", "table", "arr", "gen", "nextMethod", "i"];
const abort = new AbortController();
const readable = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.close(); } });
const values: [string, object][] = [
  ["promise", Promise.resolve(1)], ["date", new Date(0)], ["error", new TypeError("x")], ["map", new Map([[1, 2]])], ["set", new Set([1])],
  ["array iterator", [1].values()], ["map iterator", new Map([[1, 2]]).entries()], ["generator", (function* () { yield 1; })()], ["async generator", (async function* () { yield 1; })()],
  ["headers", new Headers({ a: "b" })], ["url", new URL("http://a/b")], ["blob", new Blob(["x"])], ["controller", abort], ["signal", abort.signal], ["event", new Event("x")],
  ["readable", readable], ["writable", new WritableStream()], ["decoder", new TextDecoder()], ["regexp", /a/], ["bytes", new Uint8Array(2)], ["weak ref", new WeakRef({})],
];
for (const [name, v] of values) {
  const seen = names.filter((k) => k in v || Reflect.has(v, k) || (v as Loose)[k] !== undefined || (Reflect.get(v, k) as unknown) !== undefined);
  const own = Object.getOwnPropertyNames(v).filter((k) => names.includes(k));
  console.log(name, seen.join(" "), own.length, JSON.stringify(v));
}

// A write makes a property of the program and does not touch the state of the library.
const p = Promise.resolve("kept");
(p as unknown as Loose).__state = 0;
(p as unknown as Loose)["__value"] = "lost";
console.log((p as unknown as Loose).__state, await p);
try {
  (Promise.resolve(1) as unknown as { __settled(): unknown }).__settled();
} catch (e) {
  console.log((e as Error).name);
}
const it = new Map([["k", 1]]).entries();
console.log(Object.keys({ ...it }).length, it.next().value?.join(" "));
console.log("signal" in abort, abort.signal === abort.signal, Object.keys(abort).length);
