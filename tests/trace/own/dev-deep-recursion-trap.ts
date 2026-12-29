// @deviation: #6 — Unbounded recursion traps ("call stack exhausted"); it is not a catchable RangeError and no finally block runs
function deep(n: number): number {
  return n === 0 ? 0 : 1 + deep(n - 1);
}
console.log("shallow", deep(4));
console.log("before");
try {
  console.log(deep(100000000));
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
} finally {
  // JS: finally
  console.log("finally");
}
// JS: after
console.log("after");
