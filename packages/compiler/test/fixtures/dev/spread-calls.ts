// A dynamic spread into a primitive call does not use the primitive: `xs.push(...ys)` and `Math.min(...xs)` bind to the std implementation;
// a static lib method as a value (`indirect(Math.min)`) is a static closure of the implementation, not a call.
const xs: number[] = [3];
const ys = [1, 2];
xs.push(...ys, ...new Set([9]));
console.log(xs.join(","), xs.length);
console.log(Math.min(...xs), Math.max(...xs, 10), Math.min(...[]), Math.max(...[]));
function indirect(f: (...v: number[]) => number): number {
  return f(7, 2);
}
console.log(indirect(Math.min), indirect(Math.max));
console.log([4, 9].map(Math.sqrt).join(","), ["1.5", "2"].map(Number.parseFloat).join(","));

// no fixed limit on the number of spread elements (V8 too is limited only by the stack): thousands pass; when the stack cannot hold them it is a catchable RangeError
const many = new Array<number>(10_000).fill(1);
const count = (...v: number[]): number => v.reduce((a, b) => a + b, 0);
function through(f: (...v: number[]) => number, a: number[]): number {
  return f(1, ...a);
}
class Counter { add(...v: number[]): number { return v.length; } }
const counter: { add(...v: number[]): number } = new Counter();
console.log(through(count, many), counter.add(...many));
try {
  through(count, new Array<number>(5_000_000).fill(1));
  console.log("unreached");
} catch (e) {
  console.log(e instanceof RangeError);
}

// A field holding a function is read before the arguments that write it
class Holder {
  f: (n: number) => number = (n) => n;
}
const holder = new Holder();
console.log(holder.f(((holder.f = (n) => n * 10), 2)), holder.f(2));
