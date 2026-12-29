// @deviation: #6 — Unbounded recursion through dynamically dispatched methods (two classes behind one interface) traps
// ("call stack exhausted"); Dispatch goes through thunks, which check the stack before entering the method
interface Node {
  depth(n: number): number;
}
class A implements Node {
  constructor(readonly next: Node[]) {}
  depth(n: number): number {
    return n === 0 ? 0 : 1 + (this.next[n % this.next.length] as Node).depth(n - 1);
  }
}
class B implements Node {
  constructor(readonly next: Node[]) {}
  depth(n: number): number {
    return n === 0 ? 0 : 2 + (this.next[(n + 1) % this.next.length] as Node).depth(n - 1);
  }
}
const ring: Node[] = [];
ring.push(new A(ring), new B(ring));
console.log("shallow", (ring[0] as Node).depth(9));
console.log("before");
try {
  console.log((ring[1] as Node).depth(100000000));
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
}
// JS: after
console.log("after");
