// A generator / async generator resumed by return() / throw() at a yield / await inside an array binding pattern default
// closes the source iterator exactly once (return() propagates a throwing iterator return(), throw() keeps the original
// exception), for every element position, nested patterns.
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
function* first(s: Source): Generator<number, string, number> { const [a = yield 1, b] = s; return "end " + a + b; }
function* middle(s: Source): Generator<number, string, number> { const [a, b = yield 2, c] = s; return "end " + a + b + c; }
function* last(s: Source): Generator<number, string, number> { const [a, b = yield 3] = s; return "end " + a + b; }
function* nested(s: Source): Generator<number, string, number> { const x = 0; const [[a = yield 4], y] = [[undefined], s]; return "end " + x + a + (y === s); }
function* tried(s: Source): Generator<number, string, number> {
  try { const [a = yield 6] = s; return "body " + a; } finally { log.push("finally"); }
}
async function* agen(s: Source): AsyncGenerator<number, string, number> { const [a = await Promise.resolve(7), b = yield 8] = s; return "end " + a + b; }
async function* agenYield(s: Source): AsyncGenerator<number, string, number> { const [a = yield 9] = s; return "end " + a; }

function drive(label: string, make: () => Generator<number, unknown, number>): void {
  const a = make(); a.next(); console.log(JSON.stringify(a.next(1))); flush(label + " next");
  const b = make(); b.next(); console.log(JSON.stringify(b.return(undefined))); flush(label + " return");
  const c = make(); c.next();
  try { c.throw(new Error("thrown")); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush(label + " throw");
}
async function adrive(label: string, make: () => AsyncGenerator<number, unknown, number>): Promise<void> {
  const a = make(); await a.next(); console.log(JSON.stringify(await a.next(1))); flush(label + " next");
  const b = make(); await b.next(); console.log(JSON.stringify(await b.return(undefined))); flush(label + " return");
  const c = make(); await c.next();
  try { await c.throw(new Error("thrown")); } catch (e) { log.push("caught:" + (e as Error).message); }
  flush(label + " throw");
}
async function main(): Promise<void> {
  for (const bad of [false, true]) {
    const s = new Source(bad);
    const cases: [string, () => Generator<number, unknown, number>][] = [
      ["first", () => first(s)], ["middle", () => middle(s)], ["last", () => last(s)], ["nested", () => nested(s)],
      ["try", () => tried(s)],
    ];
    for (const [label, make] of cases) {
      try { drive(label + bad, make); } catch (e) { log.push("outer:" + (e as Error).message); flush(label + bad + " escaped"); }
    }
    const acases: [string, () => AsyncGenerator<number, unknown, number>][] = [["agen", () => agen(s)], ["agenYield", () => agenYield(s)]];
    for (const [label, make] of acases) {
      try { await adrive(label + bad, make); } catch (e) { log.push("outer:" + (e as Error).message); flush(label + bad + " escaped"); }
    }
  }
}
main();
