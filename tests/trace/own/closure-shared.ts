// Several closures sharing one captured variable; captured parameters.
function pair(): { get: () => number; set: (v: number) => void } {
  let x = 1;
  return {
    get: () => x,
    set: (v) => {
      x = v;
    },
  };
}
const { get, set } = pair();
console.log(get());
set(42);
console.log(get());
function bump(start: number): () => number {
  return () => ++start;
}
const b = bump(10);
console.log(b(), b());
let outerVar = 0;
function nestedCapture(): () => () => number {
  let mid = 100;
  return () => {
    mid++;
    return () => {
      outerVar++;
      return mid + outerVar;
    };
  };
}
const level1 = nestedCapture();
const l2a = level1();
const l2b = level1();
console.log(l2a(), l2b(), l2a(), outerVar);
