// Exceptions unwinding through many frames, methods and closures.
class Parser {
  depth = 0;
  parse(n: number): number {
    this.depth++;
    if (n === 0) throw new Error(`bottom at depth ${this.depth}`);
    return this.parse(n - 1) + 1;
  }
}
const p = new Parser();
try {
  p.parse(50);
} catch (e) {
  console.log(e instanceof Error ? e.message : "", p.depth);
}
function viaCallbacks(xs: number[]): number {
  return xs.map((x) => {
    if (x > 2) throw new RangeError(`too big: ${x}`);
    return x;
  }).length;
}
try {
  viaCallbacks([1, 2, 3, 4]);
} catch (e) {
  console.log(e instanceof RangeError, e instanceof Error ? e.message : "");
}
let attempts = 0;
function flaky(): string {
  attempts++;
  if (attempts < 3) throw new Error(`attempt ${attempts} failed`);
  return `ok after ${attempts}`;
}
for (;;) {
  try {
    console.log(flaky());
    break;
  } catch (e) {
    console.log(e instanceof Error ? e.message : "");
  }
}
