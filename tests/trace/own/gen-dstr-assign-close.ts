// A generator resumed by return() / throw() at a yield inside an iterator assignment pattern closes that iterator:
// return() propagates a throwing return(), throw() keeps the original exception.
const log: string[] = [];
function flush(label: string): void { console.log(label, log.join(" ")); log.length = 0; }
class Source implements Iterable<number | undefined> {
  constructor(private badClose: boolean) {}
  [Symbol.iterator](): Iterator<number | undefined> {
    const badClose = this.badClose;
    return {
      next(): IteratorResult<number | undefined> { log.push("next"); return { done: false, value: undefined }; },
      return(): IteratorResult<number | undefined> {
        log.push("return");
        if (badClose) throw new Error("close");
        return { done: true, value: undefined };
      },
    };
  }
}
let x: number | undefined = 0;
const sink: (number | undefined)[] = [0, 0];
function* inDefault(s: Source): Generator<number, string, number> {
  [x = yield 1] = s;
  return "end " + x;
}
function* inTarget(s: Source): Generator<number, string, number> {
  [sink[yield 2]] = s;
  return "end";
}
function* inValue(s: Source): Generator<number, number, number> {
  const r = ([x = yield 3] = s);
  return r === s ? 2 : 0;
}
function* inTry(s: Source): Generator<number, string, number> {
  try { [x = yield 4] = s; return "body"; }
  finally { log.push("finally"); }
}
function drive(label: string, make: () => Generator<number, unknown, number>): void {
  const a = make(); a.next(); console.log(JSON.stringify(a.next(1))); flush(label + " next");
  const b = make(); b.next(); console.log(JSON.stringify(b.return(undefined))); flush(label + " return");
  const c = make(); c.next();
  try { c.throw(new Error("thrown")); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush(label + " throw");
}
for (const bad of [false, true]) {
  const s = new Source(bad);
  for (const [label, make] of [["default", () => inDefault(s)], ["target", () => inTarget(s)], ["value", () => inValue(s)], ["try", () => inTry(s)]] as [string, () => Generator<number, unknown, number>][]) {
    try { drive(label + bad, make); } catch (e) { log.push("outer:" + (e as Error).message); flush(label + bad + " escaped"); }
  }
}
