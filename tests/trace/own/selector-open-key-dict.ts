// (review 2): an object literal that reaches Reflect.get through a structural dictionary parameter (`Record<string, unknown>`) is still the
// literal: an open key keeps its accessors (a class's non-@reflect accessor is not readable through a computed key). A finite key type (`"payload" | "n"`) selects only those names (unit test e2e-std-reachability).
const literal = {
  n: 4,
  get payload(): number { return this.n * 3; },
  get label(): string { return "vault" + this.n; },
};
function read(o: Record<string, unknown>, k: string): unknown {
  return Reflect.get<unknown>(o, k);
}
function readFinite(o: Record<string, unknown>, k: "payload" | "label"): unknown {
  return Reflect.get<unknown>(o, k);
}
const vault = literal as unknown as Record<string, unknown>;
const parts = ["pay", "load"];
console.log(read(vault, parts.join("")), read(vault, "n"), readFinite(vault, "label"), readFinite(vault, "payload"));
