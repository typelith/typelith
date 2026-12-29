async function* count(n: number): AsyncGenerator<number, string, unknown> {
  for (let i = 0; i < n; i++) {
    const x = yield i;
    console.log("got", x);
  }
  return "end";
}

async function main(): Promise<void> {
  const g = count(3);
  console.log("start");
  const a = g.next("a");
  const b = g.next("b");
  console.log("queued");
  const ra = await a;
  console.log(ra.value, ra.done);
  const rb = await b;
  console.log(rb.value, rb.done);
  let r = await g.next("c");
  console.log(r.value, r.done);
  r = await g.next("d");
  console.log(r.value, r.done);
  r = await g.next("e");
  console.log(r.value, r.done);

  let sum = 0;
  for await (const v of count(4)) sum += v;
  console.log("sum", sum);

  for await (const v of [1, Promise.resolve(2), 3]) console.log("sync", v);

  const order: string[] = [];
  const p1 = (async () => { for await (const v of count(2)) order.push("A" + v); })();
  const p2 = (async () => { for (let i = 0; i < 4; i++) { await null; order.push("B" + i); } })();
  await p1; await p2;
  console.log(order.join(","));
}
main();
