// WeakMap / WeakSet error behaviour: keys that cannot be held weakly (set / add / getOrInsert*
// throw TypeError with V8's messages, get / has / delete answer undefined / false), and the
// iterable constructors: a bad entry, a bad key or a throwing iterator mid-way (the iterator is
// closed when the constructor rejects an element, not when next() itself throws).
class Box {
  constructor(public v: number) {}
}

function show(what: string, f: () => unknown): void {
  try {
    console.log(what, "ok", f());
  } catch (e) {
    if (e instanceof TypeError) console.log(what, "TypeError:", e.message);
    else if (e instanceof Error) console.log(what, "threw", e.name, e.message);
    else console.log(what, "threw", e);
  }
}

const wm = new WeakMap<object, number>();
// a callback that throws leaves the map unchanged
const bx = new Box(1);
show("computed throws", () => wm.getOrInsertComputed(bx, () => { throw new TypeError("from callback"); }));
console.log(wm.has(bx));

// entries that are not objects, keys that cannot be held weakly
show("entry 5", () => new WeakMap<object, number>([5] as unknown as [object, number][]));
show("entry 'ab'", () => new WeakMap<object, number>(["ab"] as unknown as [object, number][]));
show("key 1", () => new WeakMap<object, number>([[1, 2]] as unknown as [object, number][]));
show("set elem 3", () => new WeakSet<object>([new Box(1), 3] as unknown as object[]));

// a user iterable that logs next / return
class Source implements Iterable<unknown> {
  constructor(private items: unknown[], private throwAt: number) {}
  [Symbol.iterator](): Iterator<unknown> {
    let i = 0;
    const items = this.items;
    const throwAt = this.throwAt;
    return {
      next(): IteratorResult<unknown> {
        if (i === throwAt) {
          console.log("  next throws at", i);
          throw new RangeError("next failed");
        }
        if (i < items.length) {
          console.log("  next", i);
          return { value: items[i++], done: false };
        }
        return { value: undefined, done: true };
      },
      return(): IteratorResult<unknown> {
        console.log("  return called at", i);
        return { value: undefined, done: true };
      },
    };
  }
}

const k1 = new Box(1);
const k2 = new Box(2);
const k3 = new Box(3);

// bad key in the middle: closed, and the entries before it are not observable
show("map bad key mid-way", () => new WeakMap<object, number>(new Source([[k1, 1], [7, 2], [k3, 3]], -1) as unknown as Iterable<[object, number]>));
show("map bad entry mid-way", () => new WeakMap<object, number>(new Source([[k1, 1], "x", [k3, 3]], -1) as unknown as Iterable<[object, number]>));
show("set bad value mid-way", () => new WeakSet<object>(new Source([k1, k2, null, k3], -1) as unknown as Iterable<object>));
// next() throws: the error propagates, return() is not called
show("map next throws", () => new WeakMap<object, number>(new Source([[k1, 1], [k2, 2]], 1) as unknown as Iterable<[object, number]>));
show("set next throws", () => new WeakSet<object>(new Source([k1, k2], 1) as unknown as Iterable<object>));
// clean runs
const okMap = new WeakMap<object, number>(new Source([[k1, 1], [k2, 2]], -1) as unknown as Iterable<[object, number]>);
console.log(okMap.get(k1), okMap.get(k2), okMap.has(k3));
const okSet = new WeakSet<object>(new Source([k1, k3], -1) as unknown as Iterable<object>);
console.log(okSet.has(k1), okSet.has(k2), okSet.has(k3));
// an entry array with fewer than two elements: missing parts are undefined
const short = new WeakMap<object, unknown>([[k2]] as unknown as [object, unknown][]);
console.log(short.has(k2), short.get(k2));
show("empty entry", () => new WeakMap<object, unknown>([[]] as unknown as [object, unknown][]));
