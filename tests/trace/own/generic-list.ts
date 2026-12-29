// A generic singly linked list with higher-order methods.
class GNode<T> {
  constructor(public value: T, public next: GNode<T> | null) {}
}
class List<T> {
  private head: GNode<T> | null = null;
  private len = 0;
  static of<T>(xs: T[]): List<T> {
    const l = new List<T>();
    for (let i = xs.length - 1; i >= 0; i--) l.prepend(xs[i]!);
    return l;
  }
  prepend(x: T): void {
    this.head = new GNode(x, this.head);
    this.len++;
  }
  map<U>(f: (x: T) => U): List<U> {
    const xs: U[] = [];
    for (let n = this.head; n !== null; n = n.next) xs.push(f(n.value));
    return List.of(xs);
  }
  filter(p: (x: T) => boolean): List<T> {
    const xs: T[] = [];
    for (let n = this.head; n !== null; n = n.next) if (p(n.value)) xs.push(n.value);
    return List.of(xs);
  }
  fold<A>(init: A, f: (acc: A, x: T) => A): A {
    let acc = init;
    for (let n = this.head; n !== null; n = n.next) acc = f(acc, n.value);
    return acc;
  }
  size(): number {
    return this.len;
  }
  show(f: (x: T) => string): string {
    return "[" + this.fold("", (acc, x) => (acc === "" ? f(x) : acc + " " + f(x))) + "]";
  }
}
const nums = List.of([1, 2, 3, 4, 5, 6]);
console.log(nums.show((n) => String(n)), nums.size());
const evens = nums.filter((n) => n % 2 === 0);
console.log(evens.show((n) => String(n)), evens.fold(0, (a, b) => a + b));
const words = nums.map((n) => "w".repeat(n));
console.log(words.show((s) => s), words.fold(0, (a, s) => a + s.length));
