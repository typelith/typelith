// A test that rules out only one of null and undefined says nothing about the other, also when the constraint of a type parameter names both.
type Text = string | null | undefined;
function notNull<T extends Text>(x: T): string {
  if (x === null) return "null";
  return typeof x;
}
console.log(notNull(undefined), notNull(null), notNull("s"));
function notUndefined<T extends Text>(x: T): unknown {
  if (x === undefined) return "undefined";
  const y = x;
  return y;
}
console.log(notUndefined(null), notUndefined(undefined), notUndefined("s"));
function kept<T extends Text>(x: T) {
  if (x === null) return "null";
  const y = x, all = [y], o = { y };
  return [all[0], o.y, y];
}
console.log(kept(undefined), kept("s"), kept(null));
function passed<T extends Text>(x: T): NonNullable<T> | null { return x !== null ? x : null; }
console.log(passed(undefined), passed("s"), passed(null));
function member<T extends { a: number } | null | undefined>(x: T): unknown {
  if (x === null) return "null";
  const y = x;
  return y?.a;
}
console.log(member(undefined), member({ a: 1 }), member(null));
function later<T extends Text>(x: T): string {
  if (x === null) return "null";
  if (x === undefined) return "undefined";
  return x + x.length;
}
console.log(later(undefined), later(null), later("abc"));
function both<T extends Text>(x: T): number { return x != null ? x.length : x === null ? -1 : -2; }
console.log(both("abc"), both(null), both(undefined));
class Holder<T extends number | null | undefined> {
  value: T;
  constructor(value: T) { this.value = value; }
  get(): string { const v = this.value; return v !== undefined ? String(v) : "none"; }
}
console.log(new Holder(null).get(), new Holder(undefined).get(), new Holder(4).get());
function narrowedAgain<T extends Text>(x: T): unknown {
  if (x === null) return "null";
  const y = x;
  if (typeof y === "string") return y.length;
  return y ?? "missing";
}
console.log(narrowedAgain(undefined), narrowedAgain("abc"));
function asserted<T extends Text>(x: T): string {
  try { const y = x!; return `ok ${y}`; } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; }
}
console.log(asserted("s"));
