// A user class's [Symbol.iterator] reached through an Iterable<T> parameter: for-of steps its iterator, and an early exit
// (break, return, throw) calls the iterator's return(); running to the end does not.
class Countdown implements Iterable<number> {
  readonly from: number;
  constructor(from: number) {
    this.from = from;
  }
  [Symbol.iterator](): Iterator<number> {
    return new CountdownIterator(this.from);
  }
}
class CountdownIterator implements Iterator<number> {
  n: number;
  constructor(n: number) {
    this.n = n;
  }
  next(): IteratorResult<number> {
    if (this.n <= 0) return { value: undefined, done: true };
    return { value: this.n--, done: false };
  }
  return(): IteratorResult<number> {
    console.log("return() at", this.n);
    return { value: undefined, done: true };
  }
}
function upTo(xs: Iterable<number>, stop: number): number[] {
  const out: number[] = [];
  for (const x of xs) {
    if (x === stop) break;
    out.push(x);
  }
  return out;
}
function find(xs: Iterable<number>, want: number): boolean {
  for (const x of xs) if (x === want) return true;
  return false;
}
function boom(xs: Iterable<number>): void {
  for (const x of xs) if (x === 2) throw new Error("boom at " + x);
}
console.log(upTo(new Countdown(5), 3).join(","));
console.log(upTo(new Countdown(3), 0).join(","));
console.log(find(new Countdown(4), 2), find(new Countdown(2), 9));
try {
  boom(new Countdown(3));
} catch (e) {
  console.log((e as Error).message);
}
