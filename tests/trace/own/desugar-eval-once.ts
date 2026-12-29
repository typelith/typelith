// What the desugaring must evaluate exactly once, and in which order: optional chains, computed compound and logical
// writes, `continue` in do-while, the awaited close of `for await`, and errors of mixed `using` / `await using`.
const log: string[] = [];
function flush(label: string): void { console.log(label, log.join(" ")); log.length = 0; }
interface Method { base: number; m?(delta: number): number }
class Obj {
  base = 100;
  m(delta: number): number { return this.base + delta; }
}
function get(value: Obj | null): Obj | null { log.push("get"); return value; }
function arg(): number { log.push("arg"); return 7; }
console.log(get(new Obj())?.m(arg()), get(null)?.m(arg()));
flush("optional member");
function getMethod(value: Method): Method { log.push("get"); return value; }
const bare: Method = { base: 50 };
console.log(getMethod(new Obj()).m?.(arg()), getMethod(bare).m?.(arg()));
flush("optional call");

const numbers: number[] = [10, 20, 30];
function array(): number[] { log.push("array"); return numbers; }
function index(): number { log.push("index"); return 1; }
array()[index()]! += 5;
console.log(numbers.join(","));
flush("compound element");
const maybe: (number | undefined)[] = [0, undefined];
function slots(): (number | undefined)[] { log.push("slots"); return maybe; }
function key(i: number): number { log.push("key"); return i; }
function value(): number { log.push("value"); return 9; }
console.log(slots()[key(0)] ??= value(), slots()[key(1)] ??= value(), maybe.join(","));
flush("nullish element");

let runs = 0;
let after = 0;
do {
  runs++;
  if (runs === 1) continue;
  after++;
} while (runs < 1);
console.log("do-while", runs, after);

async function forAwaitBreak(): Promise<void> {
  const source: AsyncIterable<number> = {
    [Symbol.asyncIterator](): AsyncIterator<number> {
      let i = 0;
      return {
        async next(): Promise<IteratorResult<number>> { return { done: false, value: ++i }; },
        async return(): Promise<IteratorResult<number>> {
          await null;
          await null;
          log.push("closed");
          return { done: true, value: undefined };
        },
      };
    },
  };
  for await (const v of source) { if (v === 2) break; log.push("v" + v); }
  log.push("after");
  flush("for await break");
}
function describe(e: unknown): string {
  if (e instanceof SuppressedError) return "Suppressed(" + describe(e.error) + " over " + describe(e.suppressed) + ")";
  return (e as Error).message;
}
async function mixedUsing(): Promise<void> {
  try {
    using a = { [Symbol.dispose](): void { log.push("sync"); throw new Error("d-sync"); } };
    await using b = { async [Symbol.asyncDispose](): Promise<void> { log.push("async"); throw new Error("d-async"); } };
    throw new Error("body");
  } catch (e) {
    log.push(describe(e));
  }
  flush("mixed using");
}
async function main(): Promise<void> {
  await forAwaitBreak();
  await mixedUsing();
}
main();
