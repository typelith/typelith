// Member access on primitive receivers through object types that admit primitives
// the front end dispatches by owner — a number calls Number.prototype's implementation, a string reads
// String.prototype.length, a boolean calls Boolean.prototype.toString — and other values take the ordinary member
// access. Type parameters dispatch through their constraint.
function fixed(x: { toFixed(digits?: number): string }): string {
  return x.toFixed(1);
}
console.log(fixed(2.25), fixed(10), fixed({ toFixed: (d?: number) => "obj" + String(d) }));

function len(x: { readonly length: number }): number {
  return x.length;
}
console.log(len("abcd"), len([1, 2]), len({ length: 9 }), len(""));

interface Sized {
  readonly length: number;
}
function total(xs: readonly Sized[]): number {
  let n = 0;
  for (const x of xs) n += x.length;
  return n;
}
console.log(total(["ab", [1, 2, 3], { length: 4 }]));

function upper<T extends string>(s: T): string {
  return s.toUpperCase() + s.length;
}
console.log(upper("hi"), upper(""));

function lenT<T extends string | readonly number[]>(x: T): number {
  return x.length;
}
console.log(lenT("abc"), lenT([1, 2]));

function show(x: { toString(): string }): string {
  return x.toString();
}
console.log(show(5), show("s"), show(true), show({ toString: () => "o" }));

let order = "";
function digits(): number { order += "arg "; return 1; }
function ordered(x: { toFixed(digits?: number): string }): string { return x.toFixed(digits()); }
const getterReceiver = {
  get toFixed(): (d?: number) => string {
    order += "get ";
    return (d?: number): string => { order += "call "; return "obj" + String(d); };
  },
};
console.log(ordered(2.25), order);
order = "";
console.log(ordered(getterReceiver), order);
