// The dynamic-`this` probes split out of member-closure.ts (an object-literal function with a `this` parameter shared as a method value);
interface Counter {
  n: number;
  bump(by: number): number;
}

const counter: Counter = {
  n: 0,
  bump: function (this: Counter, by: number): number {
    this.n += by;
    return this.n;
  },
};
const other: Counter = { n: 1000, bump: counter.bump };
let bumps = 0;
for (let i = 0; i < 5; i++) bumps += counter.bump(i) + other.bump(1);
console.log("this", bumps, counter.n, other.n);
export {};
