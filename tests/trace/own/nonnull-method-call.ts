// `o.m!(...)` keeps the receiver: optional iterator methods called through Iterator / AsyncIterator types.
function* g(): Generator<number, number, unknown> {
  yield 1;
  return 2;
}
async function* ag(): AsyncGenerator<number, number, unknown> {
  yield 1;
  return 2;
}
async function main(): Promise<void> {
  const it: Iterator<number, number, unknown> = g();
  console.log(JSON.stringify(it.return!(5)));
  const ai: AsyncIterator<number, number, unknown> = ag();
  console.log(JSON.stringify(await ai.return!(6)));
  const si = ReadableStream.from([1]).values();
  console.log("next ok", JSON.stringify(await si.next()) !== undefined);
  const si2 = new ReadableStream<number>().values();
  console.log(JSON.stringify(await si2.return!(undefined)));
}
main();

let events = "";
const callable = function(this: unknown, x: number): number { events += "call;"; return (this as { value: number }).value + x; };
class CheckedGetter {
  value = 10;
  get method(): ((x: number) => number) | undefined { events += "get;"; return callable; }
}
function receiver(): CheckedGetter { events += "recv;"; return new CheckedGetter(); }
function argument(): number { events += "arg;"; return 7; }
console.log(receiver().method!(argument()), events);
