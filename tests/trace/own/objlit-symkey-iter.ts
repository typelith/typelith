// Object literals whose well-known-symbol-keyed members use `this` (literal classes) in a typed
// context: Symbol.iterator methods, generator methods and getters, nested closures, a spread before the key.
const log: string[] = [];

function range(lo: number, hi: number): IterableIterator<number> & { readonly remaining: number } {
  let cur = lo;
  return {
    [Symbol.iterator]() { return this; },
    get remaining(): number { return hi - cur; },
    next(): IteratorResult<number> {
      if (cur < hi) return { done: false, value: cur++ };
      return { done: true, value: undefined };
    },
    return(): IteratorResult<number> {
      log.push("return at " + cur);
      return { done: true, value: undefined };
    },
  };
}

const r = range(1, 4);
console.log(r.remaining, [...r].join(","), r.remaining);
const r2 = range(0, 10);
for (const v of r2) { if (v === 2) break; }
console.log(log.join(";"), r2.remaining);

// a generator method keyed by Symbol.iterator reading `this`, plus a getter
const bag = {
  items: ["a", "b"],
  get size(): number { return this.items.length; },
  *[Symbol.iterator](): Generator<string> { for (const it of this.items) yield it.toUpperCase(); },
};
bag.items.push("c");
console.log(bag.size, [...bag].join(""), Array.from(bag).length);

// nested closures inside the symbol-keyed method capture both `this` and an outer local
function counter(step: number) {
  let total = 0;
  return {
    label: "ctr",
    [Symbol.iterator](): Iterator<number> {
      const self = this;
      let i = 0;
      return {
        next: (): IteratorResult<number> => {
          total += step;
          i++;
          return i > 3 ? { done: true, value: undefined } : { done: false, value: total + self.label.length };
        },
      };
    },
    get total(): number { return total; },
  };
}
const c = counter(2);
console.log([...c].join(","), c.total);

// Symbol keys are not own string keys
console.log(Object.keys(bag).join(","), Object.keys(c).join(","));
const [first, ...rest] = bag;
console.log(first, rest.length);

// `[Symbol.iterator]() { return this; }` flowing into IterableIterator<T> (the TSS1057 member check used to ICE)
const selfIter: IterableIterator<number> = {
  [Symbol.iterator]() { return this; },
  next(): IteratorResult<number> { return { done: true, value: undefined }; },
};
console.log([...selfIter].length);

const base = { tag: "b", items: [1, 2, 3] };
const spread: Iterable<number> & { tag: string; items: number[] } = {
  ...base,
  [Symbol.iterator]() { return this.items.values(); },
};
console.log(spread.tag, [...spread].join(","));
let disposed = 0;
const plain = { ...base, [Symbol.dispose]: (): void => { disposed++; } };
{ using p = plain; console.log(p.tag); }
console.log(disposed, Object.keys(plain).join(","));
