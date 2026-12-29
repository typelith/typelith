// Iterator patterns interleave references, steps and defaults, then close.
const log: string[] = [];
function flush(label: string): void { console.log(label, log.join(" ")); log.length = 0; }
function d(label: string): number { log.push(label); return 7; }
function fail(): number { log.push("throw-default"); throw new Error("default"); }
function caught(e: unknown): void { log.push("caught:" + (e as Error).message); }
function* values(): Generator<number | undefined> {
  try {
    log.push("step1"); yield undefined;
    log.push("step2"); yield undefined;
    log.push("step3"); yield 3;
    log.push("done");
  } finally { log.push("close"); }
}
class Sink {
  set x(v: number | undefined) { log.push("set:" + v); }
}
function sink(): Sink { log.push("reference"); return new Sink(); }
function bad(): Sink { log.push("throw-reference"); throw new Error("reference"); }
class BadSink {
  set x(v: number | undefined) { log.push("throw-setter"); throw new Error("setter"); }
}
// return() is observable even before the first step; it can itself throw.
class Source implements Iterable<number | undefined> {
  constructor(private count: number, private badStep: boolean, private badClose: boolean) {}
  [Symbol.iterator](): Iterator<number | undefined> {
    log.push("open");
    let i = 0;
    const count = this.count;
    const badStep = this.badStep;
    const badClose = this.badClose;
    return {
      next(): IteratorResult<number | undefined> {
        log.push("next:" + i++);
        if (badStep) throw new Error("step");
        return { done: i > count, value: undefined };
      },
      return(): IteratorResult<number | undefined> {
        log.push("return");
        if (badClose) throw new Error("close");
        return { done: true, value: undefined };
      },
    };
  }
}
function main(): void {
  const [a = d("d1"), b = d("d2")] = values();
  console.log(a, b); flush("declare");
  let x: number | undefined = 0;
  let y: number | undefined = 0;
  const src = values();
  const result = ([sink().x = d("d1"), x = d("d2")] = src);
  console.log(result === src, x); flush("assign");
  const array = [0];
  function index(): number { log.push("index"); return 0; }
  [array[index()] = d("d")] = values();
  console.log(array); flush("index");
  const [c = d("d"), ...rest] = values();
  console.log(c, rest); flush("declare-rest");
  let tail: (number | undefined)[] = [];
  [x = d("d"), ...tail] = values();
  console.log(x, tail); flush("assign-rest");
  [, x = d("hole-default")] = values(); flush("hole");
  [x = d("empty1"), y = d("empty2")] = new Source(0, false, false);
  console.log(x, y); flush("exhausted");
  [] = new Source(3, false, false); flush("empty");
  const [] = new Source(3, false, false); flush("empty-declare");
  try { const [v = fail()] = values(); console.log(v); } catch (e) { caught(e); }
  flush("throw-declare");
  try { [x = fail()] = values(); } catch (e) { caught(e); }
  flush("throw-default");
  try { [bad().x] = new Source(3, false, false); } catch (e) { caught(e); }
  flush("throw-reference");
  try { [new BadSink().x] = values(); } catch (e) { caught(e); }
  flush("throw-setter");
  try { [x = fail()] = new Source(3, false, true); } catch (e) { caught(e); }
  flush("original-error");
  try { [x] = new Source(3, false, true); } catch (e) { caught(e); }
  flush("close-error");
  try { [x] = new Source(3, true, false); } catch (e) { caught(e); }
  flush("step-error");
  try { [...tail] = new Source(3, true, false); } catch (e) { caught(e); }
  flush("rest-step-error");
  // Nested iterator patterns close from the inside out on a throwing default.
  function* outer(): Generator<Iterable<number | undefined>> {
    try { log.push("outer-step"); yield values(); } finally { log.push("outer-close"); }
  }
  try { [[x = fail()] = []] = outer(); } catch (e) { caught(e); }
  flush("nested-assign");
  try { const [[v = fail()] = []] = outer(); console.log(v); } catch (e) { caught(e); }
  flush("nested-declare");
  // A reference mutates the state before next(), and a default mutates it before the next element.
  let state = 0;
  function* dependent(): Generator<number | undefined> {
    try { log.push("state:" + state); yield undefined; log.push("state:" + state); yield state; }
    finally { log.push("close"); }
  }
  function target(): Sink { state = 1; log.push("reference"); return new Sink(); }
  [target().x = (state = 2, d("default")), y] = dependent();
  console.log(y); flush("dependent");
  // Array sources keep the index fast path and observe mutations between elements.
  const xs: (number | undefined)[] = [undefined, 2, 3];
  const [first = (xs.push(4), 1), ...r] = xs;
  console.log(first, r);
}
main();
