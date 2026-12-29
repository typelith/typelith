// JSON.stringify of circular structures throws a TypeError with Node's message.
class Node2 {
  next: Node2 | null = null;
  val = 1;
}
const a = new Node2();
const b = new Node2();
a.next = b;
b.next = a;
try {
  console.log(JSON.stringify(a));
} catch (e) {
  console.log(e instanceof TypeError, (e as TypeError).message);
}
const arr: unknown[] = [1];
arr.push(arr);
try {
  JSON.stringify({ list: arr });
} catch (e) {
  console.log((e as TypeError).message);
}
// shared (non-circular) references are fine
const shared = { s: 1 };
console.log(JSON.stringify([shared, shared, { inner: shared }]));
