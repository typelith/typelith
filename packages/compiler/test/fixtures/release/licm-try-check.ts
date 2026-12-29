// release regression: a check that only runs inside a `try` in the loop body must stay inside that `try`.
// m3-licm-bce may hoist a guaranteed first-iteration check to the preheader only within the same unwind region; hoisting
// this TDZ check out of the `try` would turn the caught ReferenceError into an uncaught one.
function sumLate(): number {
  let acc = 0;
  for (let i = 0; i < 3; i++) {
    try {
      acc += late;
    } catch {
      return -1;
    }
  }
  return acc;
}
console.log("before", sumLate());
let late = 2;
console.log("after", sumLate());
