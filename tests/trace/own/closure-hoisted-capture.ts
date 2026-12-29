// Nested function declarations are hoisted; captured let/const locals are boxed early (TDZ-correct).
function foo(): void {
  let b = 1;
  function show(): void {
    console.log("b =", b);
  }
  show();
  b = 2;
  show();
}
foo();
function counter(): () => number {
  const step = 10;
  let n = 0;
  return next;
  function next(): number {
    n += step;
    return n;
  }
}
const c = counter();
console.log(c(), c());
function blocks(flag: boolean): number {
  const base = 5;
  if (flag) {
    const extra = 2;
    function add(x: number): number {
      return x + base + extra;
    }
    return add(1);
  }
  return base;
}
console.log(blocks(true), blocks(false));
function mutual(n: number): boolean {
  const zero = 0;
  function isEven(k: number): boolean {
    return k === zero ? true : isOdd(k - 1);
  }
  function isOdd(k: number): boolean {
    return k === zero ? false : isEven(k - 1);
  }
  return isEven(n);
}
console.log(mutual(10), mutual(7));
