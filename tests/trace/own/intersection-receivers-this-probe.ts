// The dynamic-`this` probes split out of intersection-receivers.ts (a method called with `.call` on another receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
type Q = { v: number } & { f(k: number): number; g: (k: number) => number };
const q: Q = {
  v: 3,
  f(k: number): number {
    return this.v + k;
  },
  g: (k: number): number => k * 2,
};
console.log(q.f(1), q.g(5), q.f.call({ v: 100, f: q.f, g: q.g }, 1));
