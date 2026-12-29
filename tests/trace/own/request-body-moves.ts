// A Request made from one whose body stream is already out reads that stream; the old one stays in place, locked.
const url = "https://example.org/";
async function main(): Promise<void> {
  const first = new Request(url, { method: "POST", body: "abc" });
  const stream = first.body!;
  const second = new Request(first);
  console.log(stream === first.body, stream === second.body, stream.locked, first.bodyUsed, second.bodyUsed);
  console.log(await second.text(), second.bodyUsed);
  try { await first.text(); } catch (e) { console.log((e as Error).name); }

  let why: unknown;
  const source = new ReadableStream<Uint8Array>({
    pull(c) { c.enqueue(new Uint8Array([65])); },
    cancel(reason) { why = reason; },
  }, { highWaterMark: 0 });
  const endless = new Request(new Request(url, { method: "POST", body: source, duplex: "half" }));
  const reader = endless.body!.getReader();
  console.log((await reader.read()).value![0], source.locked);
  await reader.cancel("stop");
  console.log(why);
  await new Promise<void>((done) => setTimeout(done, 0));
  if (source.locked || stream.locked) throw new Error("moved body kept the source locked");
  source.getReader().releaseLock();

  const move = (body: ReadableStream<Uint8Array>) => new Request(new Request(url, { method: "POST", body, duplex: "half" }));
  await move(new ReadableStream<Uint8Array>({ start(c) { c.close(); } })).body!.getReader().closed;
  const failed = move(new ReadableStream<Uint8Array>({ start(c) { queueMicrotask(() => c.error("failed")); } }));
  if (await failed.body!.getReader().closed.then(() => "closed", (e: unknown) => e) !== "failed") throw new Error("lost source error");

  const live = new ReadableStream<Uint8Array>({ cancel(reason) { why = reason; } });
  const upload = new Request(url, { method: "POST", body: live, duplex: "half" });
  const signal = AbortSignal.abort(new Error("stop upload"));
  const rejected = await fetch(upload, { signal }).then(() => null, (e: unknown) => e);
  await new Promise<void>((done) => setTimeout(done, 0)); // allow cancellation through Node's pipe
  if (rejected !== signal.reason || why !== signal.reason) throw new Error("lost pre-abort reason");

  const broken = new ReadableStream<Uint8Array>({ pull(c) { c.error(new RangeError("bad")); } }, { highWaterMark: 0 });
  const last = new Request(new Request(url, { method: "POST", body: broken, duplex: "half" }));
  try { await last.text(); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  await new Promise<void>((done) => setTimeout(done, 0));
  if (broken.locked) throw new Error("failed body kept the source locked");
}
main();
