// IteratorValue in array patterns: an elision steps without reading `value`; an error from reading `value` does not close
// the iterator; `return` is read once per close and called on the iterator; nested patterns close from the inside out.
const log: string[] = [];
function flush(label: string): void { console.log(label, log.join(" ")); log.length = 0; }
class Result {
  bad: boolean;
  constructor(bad: boolean) { this.bad = bad; }
  get done(): false { return false; }
  get value(): number {
    log.push("value");
    if (this.bad) throw new Error("value");
    return 1;
  }
}
class Source implements Iterable<number> {
  bad: boolean;
  constructor(bad: boolean) { this.bad = bad; }
  [Symbol.iterator](): Iterator<number> {
    const bad = this.bad;
    return {
      next(): IteratorResult<number> { log.push("next"); return new Result(bad); },
      return(): IteratorResult<number> { log.push("return"); return { done: true, value: undefined }; },
    };
  }
}
function elisions(): void {
  const [,] = new Source(true);
  flush("elision declare");
  [,] = new Source(true);
  flush("elision assign");
  const [, b] = new Source(false);
  console.log(b);
  flush("elision then element");
}
function throwingValue(): void {
  try { const [a] = new Source(true); console.log(a); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush("declare");
  let x: number | undefined = 0;
  try { [x] = new Source(true); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush("assign");
  try { const [...rest] = new Source(true); console.log(rest); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush("rest");
}
class Getter implements Iterable<number | undefined> {
  item: number | undefined;
  constructor(item: number | undefined) { this.item = item; }
  [Symbol.iterator](): Iterator<number | undefined> {
    return new GetterIterator(this.item);
  }
}
class GetterIterator implements Iterator<number | undefined> {
  item: number | undefined;
  constructor(item: number | undefined) { this.item = item; }
  next(): IteratorResult<number | undefined> { return { done: false, value: this.item }; }
  get return(): () => IteratorResult<number | undefined> {
    log.push("get");
    return (): IteratorResult<number | undefined> => {
      log.push("called");
      throw new Error("close");
    };
  }
}
// return() is called on the iterator itself.
class MethodIterator implements Iterator<number> {
  self: MethodIterator | undefined;
  next(): IteratorResult<number> { return { done: false, value: 1 }; }
  return(): IteratorResult<number> {
    log.push("this:" + (this === this.self));
    return { done: true, value: undefined };
  }
}
class Method implements Iterable<number> {
  [Symbol.iterator](): Iterator<number> {
    const iterator = new MethodIterator();
    iterator.self = iterator;
    return iterator;
  }
}
function receiver(source: Iterable<number>): void {
  const [a] = source;
  for (const v of source) break;
  console.log(a);
  flush("receiver");
}
function fail(): number { throw new Error("body"); }
function returnGetter(source: Iterable<number | undefined>, empty: Iterable<number | undefined>): void {
  const run = (label: string, f: () => void): void => {
    try { f(); } catch (e) { log.push("caught:" + (e as Error).message); }
    flush(label);
  };
  run("pattern", () => { const [a] = source; console.log(a); });
  run("pattern throw", () => { const [a = fail()] = empty; console.log(a); });
  run("loop break", () => { for (const v of source) break; });
  run("loop throw", () => { for (const v of source) fail(); });
}
// An inner pattern closes before the outer one reads its next element; a default sees the bindings before it.
function source<T>(name: string, values: T[]): Iterable<T | undefined> {
  return {
    [Symbol.iterator](): Iterator<T | undefined> {
      let i = 0;
      return {
        next(): IteratorResult<T | undefined> { log.push(name + i); return { done: false, value: values[i++] }; },
        return(): IteratorResult<T | undefined> { log.push("close-" + name); return { done: true, value: undefined }; },
      };
    },
  };
}
function nested(): void {
  const empty = source<number>("none", []);
  const input = source("outer", [source("a", [3]), source("b", []), undefined]);
  const [[a] = empty, [b = a] = empty, [c = b] = empty] = input;
  console.log(a, b, c);
  flush("nested");
}
elisions();
throwingValue();
returnGetter(new Getter(1), new Getter(undefined));
receiver(new Method());
nested();
