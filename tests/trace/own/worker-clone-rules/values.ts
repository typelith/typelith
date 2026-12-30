const isMap = (v: unknown): v is Map<unknown, unknown> => v instanceof Map;
const isSet = (v: unknown): v is Set<unknown> => v instanceof Set;

export function describeValue(v: unknown): string {
  if (v instanceof RegExp) return `RegExp ${v.source} ${v.flags} ${v.lastIndex} ${v.test("xAb")}`;
  if (v instanceof Date) return "Date " + v.getTime();
  if (v instanceof DOMException) return `DOMException ${v.name} ${v.message} ${v.code}`;
  if (v instanceof Error) return `${v.name} ${v.message} cause ${describeValue(v.cause)}`;
  if (isMap(v)) return "Map " + [...v].map(([k, x]) => describeValue(k) + "=>" + describeValue(x)).join();
  if (isSet(v)) return "Set " + [...v].map(describeValue).join();
  if (v instanceof Uint8Array) return "Uint8Array " + v.join();
  if (v instanceof Float64Array) return "Float64Array " + v.join();
  if (v instanceof ArrayBuffer) return "ArrayBuffer " + v.byteLength;
  if (Array.isArray(v)) return "[" + v.map(describeValue).join() + "]";
  if (typeof v === "bigint") return v + "n";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "object" && v !== null) {
    return "{" + Object.entries(v).map(([k, x]) => k + ":" + describeValue(x)).join() + "}";
  }
  return Object.is(v, -0) ? "-0" : String(v);
}

export function samples(): [string, unknown][] {
  const sticky = /ab/gi;
  sticky.lastIndex = 2;
  class Own extends RangeError { extra = 1; }
  return [
    ["primitives", [1, -0, NaN, "é😀", 12345678901234567890n, true, null, undefined]],
    ["regexp", sticky],
    ["regexp inside", { list: [/a/, /a/], map: new Map([["k", /b/y]]) }],
    ["date", new Date(86400000)],
    ["map and set", new Map<unknown, unknown>([[{ k: 1 }, new Set([1, "a"])], ["b", [2]]])],
    ["error", new TypeError("wrong", { cause: { why: 1 } })],
    ["error subclass", new Own("own")],
    ["exception", new DOMException("gone", "AbortError")],
    ["bytes", new Uint8Array([1, 2, 3])],
    ["floats", new Float64Array([0.5, -1])],
    ["buffer", new ArrayBuffer(8)],
  ];
}

export function uncloneable(): [string, () => unknown][] {
  return [
    ["function", () => () => 1],
    ["function inside", () => ({ a: [{ f(): number { return 1; } }] })],
    ["class", () => class A {}],
    ["promise", () => Promise.resolve(1)],
    ["weak map", () => new WeakMap()],
    ["url", () => new URL("http://a/b")],
    ["headers", () => ({ h: new Headers() })],
    ["search params", () => new URLSearchParams("a=1")],
  ];
}
