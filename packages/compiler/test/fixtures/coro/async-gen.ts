// async generator: await before yield, next() queueing, return() runs finally
async function* ag(n: number): AsyncGenerator<number, string, unknown> {
  try {
    for (let i = 0; i < n; i++) {
      yield i;
      await null;
      console.log("ag resumed after", i);
    }
  } finally {
    console.log("ag finally");
  }
  return "ag done";
}

async function main(): Promise<void> {
  const it = ag(3);
  let r = await it.next();
  while (r.done !== true) {
    console.log("ag", r.value);
    r = await it.next();
  }
  console.log("ag end", r.value);
  const it2 = ag(5);
  const first = await it2.next();
  console.log("first", first.value);
  const rr = await it2.return("stop");
  console.log("return", rr.value, rr.done);
  const it3 = ag(2);
  it3.next().then((x) => console.log("queued 1", x.value));
  it3.next().then((x) => console.log("queued 2", x.value));
  console.log("queued both");
}

main().then(() => console.log("main done"));
console.log("sync end");
