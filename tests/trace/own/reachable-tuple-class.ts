// @deviation: #1 — Checks the elements of a cast to a tuple type; the cast of `[{}]` to `[C]` throws a catchable TypeError.
class C { value = 17; }
function lengthOf(x: unknown): number {
  return (x as unknown as readonly [C]).length;
}
try {
  console.log(lengthOf([{}]));
} catch (e) {
  console.log(e instanceof TypeError ? "TypeError" : "?", (e as Error).message);
}
// C is referenced only through the tuple type: the guard needs its TypeInfo linked.
console.log(lengthOf([new C()]));
