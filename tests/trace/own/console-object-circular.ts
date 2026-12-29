// console.log of self-referencing class instances prints [Circular *1].
class Node2 {
  next: Node2 | null = null;
  v: number;
  constructor(v: number) {
    this.v = v;
  }
}
const a = new Node2(1);
console.log(a);
const b = new Node2(2);
a.next = b;
console.log(a);
b.next = a;
console.log(a);
console.log([a]);
const self = new Node2(3);
self.next = self;
console.log(self, { s: self });
const arr: unknown[] = [1];
arr.push(arr);
console.log(arr);
class Pair {
  l: Pair | null = null;
  r: Pair | null = null;
}
const p = new Pair();
const q = new Pair();
p.l = q;
q.l = p;
q.r = q;
console.log(p);
