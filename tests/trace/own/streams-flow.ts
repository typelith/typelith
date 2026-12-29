async function main(): Promise<void> {
  const events: string[] = [];
  const branches = new ReadableStream<Uint8Array>({
    type: "bytes",
    pull(c) { c.enqueue(new Uint8Array([1, 2, 3])); },
    cancel(reason) { events.push((reason as string[]).join("+")); },
  }).tee();
  const l = branches[0].getReader({ mode: "byob" });
  const r = branches[1].getReader();
  const a = (await l.read(new Uint8Array(3))).value!;
  a[0] = 9;
  console.log("tee", a[0], (await r.read()).value![0]);
  const canceled = l.cancel("left").then(() => { events.push("settled"); });
  events.push("right");
  await r.cancel("right");
  await canceled;
  console.log("cancel", events.join("|"));

  const input = new ReadableStream<number>({ start(c) { c.enqueue(5); c.close(); } });
  const out = input.pipeThrough(new TransformStream<number, number>({
    transform(n, c) { c.enqueue(n + 1); }, flush(c) { c.enqueue(7); },
  })).getReader();
  console.log("through", (await out.read()).value, (await out.read()).value, (await out.read()).done);
  let finish: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => { finish = resolve; });
  const writer = new WritableStream<number>({
    write() { events.push("write"); return blocked; },
    abort(reason) { events.push(String(reason)); },
  }, { highWaterMark: 1, size(n) { return n; } }).getWriter();
  const w = writer.write(4);
  await Promise.resolve();
  console.log("pressure", writer.desiredSize);
  const abort = writer.abort("stop");
  finish!();
  await w;
  await abort;
  console.log("abort", events.join("|"));
  const bad = new WritableStream<number>({}, { size() { return Infinity; } }).getWriter();
  try { await bad.write(1); } catch (e) { console.log("size", (e as Error).name); }
}
main();
