// Closing an iterator after an abrupt exit through an Iterable<T> (std's iteration protocol): when the loop body or the
// destructuring pattern throws, an error from return() is dropped and the original exception wins; after break, an error
// from return() propagates (ES IteratorClose).
class Noisy implements Iterable<number> {
  [Symbol.iterator](): Iterator<number> {
    return new NoisyIterator();
  }
}
class NoisyIterator implements Iterator<number> {
  n = 0;
  next(): IteratorResult<number> {
    this.n++;
    return { value: this.n, done: false };
  }
  return(): IteratorResult<number> {
    console.log("return() called");
    throw new Error("from return()");
  }
}
class Holes implements Iterable<number | undefined> {
  [Symbol.iterator](): Iterator<number | undefined> {
    return new HolesIterator();
  }
}
class HolesIterator implements Iterator<number | undefined> {
  next(): IteratorResult<number | undefined> {
    return { value: undefined, done: false };
  }
  return(): IteratorResult<number | undefined> {
    console.log("holes return() called");
    throw new Error("from holes return()");
  }
}
function bodyThrows(xs: Iterable<number>): void {
  for (const x of xs) if (x === 2) throw new Error("from the body");
}
function breaks(xs: Iterable<number>): void {
  for (const x of xs) if (x === 2) break;
}
function defaultThrows(xs: Iterable<number | undefined>): number {
  const [a = fail()] = xs;
  return a;
}
function fail(): number {
  throw new Error("from the default");
}
for (const f of [(): void => bodyThrows(new Noisy()), (): void => breaks(new Noisy())]) {
  try {
    f();
    console.log("no error");
  } catch (e) {
    console.log("caught:", (e as Error).message);
  }
}
for (const src of [new Noisy(), new Holes()]) {
  try {
    console.log(defaultThrows(src));
  } catch (e) {
    console.log("caught:", (e as Error).message);
  }
}
