// A generic stack and a generic queue.
class Stack<T> {
  private items: T[] = [];
  push(x: T): void {
    this.items.push(x);
  }
  pop(): T | undefined {
    return this.items.pop();
  }
  peek(): T | undefined {
    return this.items[this.items.length - 1];
  }
  size(): number {
    return this.items.length;
  }
  isEmpty(): boolean {
    return this.items.length === 0;
  }
}
const s = new Stack<number>();
for (let i = 1; i <= 5; i++) s.push(i * i);
console.log(s.size(), s.peek());
let out = "";
while (!s.isEmpty()) out += `${s.pop()} `;
console.log(out, s.pop(), s.peek());
function balanced(text: string): boolean {
  const st = new Stack<string>();
  for (const c of text) {
    if (c === "(" || c === "[" || c === "{") st.push(c);
    else if (c === ")" || c === "]" || c === "}") {
      const open = st.pop();
      if (open === undefined) return false;
      if ((c === ")" && open !== "(") || (c === "]" && open !== "[") || (c === "}" && open !== "{")) return false;
    }
  }
  return st.isEmpty();
}
console.log(balanced("([]{()})"), balanced("(]"), balanced("(("), balanced(""), balanced("a(b)c"));
class Queue<T> {
  private inbox: T[] = [];
  private outbox: T[] = [];
  enqueue(x: T): void {
    this.inbox.push(x);
  }
  dequeue(): T | undefined {
    if (this.outbox.length === 0) {
      while (this.inbox.length > 0) this.outbox.push(this.inbox.pop()!);
    }
    return this.outbox.pop();
  }
}
const q = new Queue<string>();
q.enqueue("a");
q.enqueue("b");
console.log(q.dequeue());
q.enqueue("c");
console.log(q.dequeue(), q.dequeue(), q.dequeue());
