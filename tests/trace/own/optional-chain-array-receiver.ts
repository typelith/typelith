// A method call on a property read inside an optional chain whose base is a call (`v.get(k)?.fields.find(…)`): past the
// null test the property is the array itself, so `.find` is Array.prototype.find, not a method send on `T[] | undefined`.
interface F {
  readonly name: string;
}
interface C {
  readonly fields: readonly F[];
  readonly tags?: readonly string[];
}
interface V {
  get(k: string): C | undefined;
}
const c: C = { fields: ["x", "y"].map((n) => ({ name: n })), tags: ["t1", "t2"] };
const v: V = { get: (k: string): C | undefined => (k === "a" ? c : undefined) };
console.log(v.get("a")?.fields.find((x) => x.name === "y")?.name);
console.log(v.get("b")?.fields.find((x) => x.name === "y")?.name);
console.log(v.get("a")?.fields.map((x) => x.name).join("+"), v.get("a")?.fields.length);
console.log(v.get("a")?.tags?.indexOf("t2"), v.get("b")?.tags?.indexOf("t2"));
const viaCall = (): C | undefined => c;
console.log(viaCall()?.fields.some((x) => x.name === "x"));
