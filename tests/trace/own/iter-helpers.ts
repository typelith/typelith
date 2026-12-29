function* numbers(tag: string): Generator<number> {
  try {
    for (let i = 0; i < 5; i++) {
      console.log(tag, i);
      yield i;
    }
  } finally { console.log(tag, "closed"); }
}
const chain = numbers("lazy").drop(1.9).filter((v, i) => i % 2 === 0).map((v, i) => v + i).take(2);
console.log("start", chain.next().value);
console.log(chain.toArray().join(","));
console.log([1, 2].values().flatMap(x => [x, x + 1]).reduce((s, x, i) => s + x + i));
console.log(Iterator.from([1, 2]).reduce((a, b) => a + b, 10));
console.log(numbers("find").find(x => x === 1));
console.log(numbers("some").some(x => x === 0));
console.log(numbers("every").every(x => x < 1));
try { numbers("throw").forEach(x => { throw new Error("callback"); }); }
catch (e) { console.log((e as Error).message); }
const started = numbers("invalid");
started.next();
try { started.drop(NaN); } catch (e) { console.log(e instanceof RangeError); }
const a = [3, 4].values();
console.log(a.take(0).next().done, a.next().value);
for (const x of numbers("outer").flatMap(() => numbers("inner"))) { console.log(x); break; }
class Count {
  i = 0;
  get next(): () => IteratorResult<number> {
    console.log("get next");
    return () => ({ value: this.i++, done: false });
  }
  return(): IteratorResult<number> {
    console.log("return", this.i);
    throw new Error("closing");
  }
}
try { Iterator.from(new Count()).map(() => { throw new Error("mapping"); }).next(); }
catch (e) { console.log((e as Error).message); }
try { Iterator.from(new Count()).some(x => x === 1); }
catch (e) { console.log((e as Error).message); }
// A structural view lets the call reach the method's argument validation.
const bad: { filter(fn: unknown): unknown } = Iterator.from(new Count());
try { bad.filter(null); }
catch (e) { console.log(e instanceof TypeError); }
const unstarted = Iterator.from(new Count()).take(1);
try { unstarted.return!(); } catch (e) { console.log((e as Error).message); }
console.log(unstarted.next().done);
const empty: number[] = [];
try { empty.values().reduce((x, y) => x + y); } catch (e) { console.log(e instanceof TypeError); }
const typed = new Uint8Array([8, 9]).values();
console.log(Iterator.from(typed) === typed, typed.drop(1).toArray().join(","));
console.log([1, 2].values().take(-0.5).toArray().length);

const conversion: { take(limit: unknown): unknown } = Iterator.from(new Count());
try { conversion.take({ valueOf(): number { console.log("limit"); throw new Error("coercion"); } }); }
catch (e) { console.log((e as Error).message); }
