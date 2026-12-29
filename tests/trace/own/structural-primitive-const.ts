// A binding of an interface type whose initializer is a primitive: the compiler knows the value's own type at every read, also in
// the arm for objects that never runs, and at a member that the primitive does not have.
interface Joins { concat(s: string): string }
interface Has { includes(s: string): boolean; readonly length: number; tag?: string }
interface Fixed { toFixed(digits?: number): string; unit?: string }
interface Yes { valueOf(): boolean; label?: string }
const joins: Joins = "a";
const has: Has = "abc";
const fixed: Fixed = 1.25;
const yes: Yes = true;
console.log(joins.concat("b"), has.includes("b"), has.length, fixed.toFixed(1), yes.valueOf());
console.log(has.tag, fixed.unit, yes.label, has.tag ?? "none");
function local(): string {
  const one: Joins = "x";
  const own: Joins = { concat: (s: string): string => "own " + s };
  return one.concat("y") + " " + own.concat("z");
}
console.log(local());
