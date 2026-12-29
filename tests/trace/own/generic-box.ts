// Generic classes: Box<T> and Pair<A, B>.
class Box<T> {
  constructor(public value: T) {}
  map<U>(f: (x: T) => U): Box<U> {
    return new Box(f(this.value));
  }
  get(): T {
    return this.value;
  }
  set(v: T): void {
    this.value = v;
  }
}
const b = new Box(10);
const s = b.map((x) => `#${x}`);
console.log(b.get(), s.get(), s.map((t) => t.length).get());
b.set(b.get() * 2);
console.log(b.value);
class Pair<A, B> {
  constructor(readonly fst: A, readonly snd: B) {}
  swap(): Pair<B, A> {
    return new Pair(this.snd, this.fst);
  }
  show(f: (a: A) => string, g: (b: B) => string): string {
    return `<${f(this.fst)}, ${g(this.snd)}>`;
  }
}
const p = new Pair(1, "one");
const q = p.swap();
console.log(p.show((n) => String(n), (x) => x), q.show((x) => x.toUpperCase(), (n) => n.toFixed(1)));
const boxes: Box<number>[] = [new Box(1), new Box(2), new Box(3)];
console.log(boxes.map((bx) => bx.get()).reduce((a, c) => a + c, 0));
const nested = new Box(new Box("deep"));
console.log(nested.get().get());
