// @deviation: #6 — Unbounded mutual recursion traps ("call stack exhausted") like direct recursion (#362: only functions in
// recursion cycles check the stack on entry); it is not a catchable RangeError and no finally block runs
function ping(n: number): number {
  return n === 0 ? 0 : 1 + pong(n - 1);
}
function pong(n: number): number {
  return n === 0 ? 0 : 2 + ping(n - 1);
}
console.log("shallow", ping(5), pong(5));
console.log("before");
try {
  console.log(ping(100000000));
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
}
// JS: after
console.log("after");
