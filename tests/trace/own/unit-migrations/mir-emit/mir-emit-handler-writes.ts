function thrower(k: number): void { if (k > 0) throw new Error('t'); }
class Box { v = 0; }
function vars(k: number): number {
  let x = 0;
  let y = 1;
  try {
    x = 1;
    y = x + k;
    thrower(k);
    x = 2;
  } catch (e) {
    return x * 100 + y;
  }
  return x;
}
function mem(b: Box, k: number): number {
  const a = b.v;          // read before the try: must not be reused for the read in the handler
  try {
    b.v = 5;
    thrower(k);
    b.v = 6;
  } catch (e) {
    return a * 10 + b.v;
  }
  return b.v;
}
function inLoop(k: number): string {
  let s = '';
  const b = new Box();
  for (let i = 0; i < 4; i++) {
    let t = 0;
    try {
      t = i * 2;
      b.v = t;
      thrower(i - k);
      t = -1;
    } catch (e) {
      s += t + ':' + b.v + ' ';
    }
  }
  return s;
}
const b = new Box();
console.log(vars(0), vars(3), mem(b, 0), mem(new Box(), 1), inLoop(1));
export {};
