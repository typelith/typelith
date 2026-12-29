// a method read by a well-known symbol key as a value keeps its receiver requirement, as one read by name does
// (`o[Symbol.iterator]` is HK_PROP "@\x01iterator" with the method value's `this` type); called back with its own
// receiver through `.call` it runs on that receiver.
class Bag {
  items: number[] = [4, 5];
  *[Symbol.iterator](): Generator<number> {
    yield* this.items;
  }
}
const b = new Bag();
const m = b[Symbol.iterator];
console.log([...m.call(b)].join());
const xs = [1, 2, 3];
const iterFn = xs[Symbol.iterator];
console.log([...iterFn.call(xs)].join());
const named = b.items.push;
console.log(named.call(b.items, 6), b.items.join());
