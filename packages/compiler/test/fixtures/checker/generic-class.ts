class Box<T> {
  value: T;
  constructor(v: T) {
    this.value = v;
  }
  map<U>(f: (x: T) => U): Box<U> {
    return new Box<U>(f(this.value));
  }
  get(): T {
    return this.value;
  }
}
class NumBox extends Box<number> {
  twice(): number {
    return this.get() * 2;
  }
}
const b = new Box("abc").map((s) => s.length);
console.log(b.get(), new NumBox(4).twice());
