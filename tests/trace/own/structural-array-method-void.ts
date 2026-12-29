// A std method that returns a value stands in for a structural `void` one (Array.push as `push(v): void`): the result is
// dropped, never checked for `undefined`, and still there for whoever reads it.
interface Sink { push(v: number): void }
interface Prop { push: (v: number) => void }
interface Gen<R> { push(v: number): R }
interface Table { set(key: string, value: number): void; delete(key: string): void }
interface Each { map(f: (x: number) => number): void }
interface Text { concat(s: string): void }
class Sum { total = 0; push(v: number): number { return this.total += v; } }

const xs: number[] = [];
function put(sink: Sink, v: number): void { sink.push(v); }
function maybe(sink: Sink | undefined): unknown { return sink?.push(1); }
function either(sink: Sink, push: boolean): void | string { return push ? sink.push(1) : "none"; }
function id<T>(x: T): T { return x; }
function table(t: Table): void { t.set("k", 1); t.delete("k"); t.set("l", 2); }
function text(t: Text): void { t.concat("b"); }

const sum = new Sum();
put(xs, 1);
put(sum, 5);
console.log(xs, sum.total);
const sink: Sink = xs, prop: Prop = xs, gen: Gen<void> = xs;
prop.push(2);
gen.push(3);
const kept: unknown = sink.push(4);
const bound = sink.push(5);
console.log(kept, typeof bound, bound === undefined, id<unknown>(sink.push(6)));
console.log(maybe(xs), maybe(undefined));
console.log(either(xs, true) !== undefined, either(xs, false));
const all: void[] = [sink.push(1)];
console.log(all.length, all[0] === undefined);
const entries = new Map<string, number>();
table(entries);
console.log([...entries.keys()]);
text("a");
const each: Each = [1];
each.map(x => x + 1);
function* ends(s: Sink): Generator<void> { yield s.push(1); }
for (const end of ends(xs)) console.log(typeof end);
function guarded(s: Sink): unknown {
  let last: unknown;
  try { const r = s.push(1); last = r; } catch (e) { last = e instanceof TypeError; }
  return last;
}
console.log(guarded(xs));
async function main(): Promise<void> {
  const now: unknown = await sink.push(1);
  const later: Promise<void> = Promise.resolve(sink.push(1));
  const settled: unknown = await later;
  console.log(now, settled);
}
void main();
