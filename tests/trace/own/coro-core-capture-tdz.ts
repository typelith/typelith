// @lith-internals
// Core scope conversion must precede coroutine splitting, retaining shared boxes and TDZ.
function outer(): () => Promise<void> {
  let total = 1;
  return async () => {
    const inc = () => ++total;
    console.log(inc());
    await 0;
    console.log(inc());
    const read = () => late;
    try { console.log(read()); } catch (e) { console.log(e instanceof ReferenceError); }
    let late = 7;
    await 0;
    late++;
    console.log(read());
    const fs: (() => number)[] = [];
    for (let i = 0; i < 3; i++) { fs.push(() => i); await 0; }
    console.log(fs[0]!(), fs[1]!(), fs[2]!());
  };
}
class Counter {
  value = 10;
  run(): () => Promise<void> {
    return async () => { await 0; this.value++; console.log(this.value); };
  }
}
let defaults = 0;
function* gen(x: number = ++defaults): Generator<number, void, unknown> {
  const read = () => x;
  x++;
  yield read();
  x++;
  yield read();
}
async function main(): Promise<void> {
  const f = outer();
  await f(); await f();
  await new Counter().run()();
  const m = new Map<string, number>();
  m.set("x", await Promise.resolve(9));
  console.log(m.get("x"));
  const g = gen();
  console.log(defaults);
  console.log(g.next().value, g.next().value);
}
main();
