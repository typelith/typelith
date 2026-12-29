// A linked list built from class instances with nullable links.
class ListNode {
  next: ListNode | null = null;
  constructor(public value: number) {}
}
class LinkedList {
  head: ListNode | null = null;
  size = 0;
  push(v: number): void {
    const n = new ListNode(v);
    n.next = this.head;
    this.head = n;
    this.size++;
  }
  reverse(): void {
    let prev: ListNode | null = null;
    let cur = this.head;
    while (cur !== null) {
      const nx: ListNode | null = cur.next;
      cur.next = prev;
      prev = cur;
      cur = nx;
    }
    this.head = prev;
  }
  toArray(): number[] {
    const out: number[] = [];
    for (let n = this.head; n !== null; n = n.next) out.push(n.value);
    return out;
  }
  removeIf(pred: (v: number) => boolean): number {
    let removed = 0;
    while (this.head !== null && pred(this.head.value)) {
      this.head = this.head.next;
      removed++;
    }
    let n = this.head;
    while (n !== null && n.next !== null) {
      if (pred(n.next.value)) {
        n.next = n.next.next;
        removed++;
      } else n = n.next;
    }
    this.size -= removed;
    return removed;
  }
}
const l = new LinkedList();
for (let i = 1; i <= 10; i++) l.push(i);
console.log(l.toArray().join(","), l.size);
l.reverse();
console.log(l.toArray().join(","));
console.log(l.removeIf((v) => v % 3 === 0), l.toArray().join(","), l.size);
