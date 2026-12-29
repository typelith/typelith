// A discarded yield result accepts the undefined sent by next(), even with TNext=number.
function* g(): Generator<number, unknown, number> {
  yield 1;
  (yield 2);
  (yield 3), console.log("comma");
  void (yield 4);
  for (yield 5; false;) {}
  for (let i = 0; i < 1; yield 6) i++;
  const value = yield 7;
  console.log("used", value);
  return undefined;
}
const it = g();
for (let i = 0; i < 7; i++) console.log(JSON.stringify(it.next()));
console.log(JSON.stringify(it.next(42)));
console.log(JSON.stringify(it.next()));

async function* ag(): AsyncGenerator<number, unknown, number> { yield 8; return undefined; }
async function main(): Promise<void> {
  const a = ag();
  console.log(JSON.stringify(await a.next()));
  console.log(JSON.stringify(await a.next()));
}
main();
