interface I {
  a(x: number): number;
}
const src = { a(x: number) { return x + 1; } };
const dst: I = { ...src };
console.log("spread:", dst.a(41));

// Object rest destructuring on a closed object literal with method shorthand
const withExtra = { x: 10, a(n: number) { return n + 1; } };
const { x, ...rest } = withExtra;
console.log("rest:", x, rest.a(41));

// Object.assign copying method shorthand onto a plain/interface target
const assigned: I = Object.assign({ a: (_n: number) => 0 }, src);
console.log("assign:", assigned.a(41));
