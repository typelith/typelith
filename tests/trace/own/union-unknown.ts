// unknown values narrowed with typeof, instanceof and Array.isArray.
function show(x: unknown): string {
  if (typeof x === "number") return `num ${x}`;
  if (typeof x === "string") return `str ${x}`;
  if (typeof x === "boolean") return `bool ${x}`;
  if (x === undefined) return "undef";
  if (x === null) return "null";
  if (x instanceof Error) return `error ${x.message}`;
  if (Array.isArray(x)) return `array ${x.length}`;
  if (typeof x === "function") return "function";
  return "object";
}
class Thing {}
const vals: unknown[] = [1, -0, "s", true, undefined, null, new Error("e"), [1, 2, 3], () => 1, new Thing(), 2 ** 40];
for (const v of vals) console.log(show(v));
const u: unknown = 42;
const n = typeof u === "number" ? u + 1 : 0;
console.log(n);
