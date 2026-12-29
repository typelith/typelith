async function main(): Promise<void> {
  let c: ReadableByteStreamController | undefined;
  const s = new ReadableStream<Uint8Array>({ type: "bytes", autoAllocateChunkSize: 8, start(x) { c = x; } });
  const first = s.getReader();
  const pending = first.read().catch((e: unknown) => (e as Error).name);
  const held = c!.byobRequest!;
  first.releaseLock();
  const second = s.getReader({ mode: "byob" });
  const next = second.read(new Uint8Array(4));
  (held.view as Uint8Array)[0] = 23;
  held.respond(1);
  console.log("default-byob", await pending, (await next).value![0]);
  const released = second.read(new Uint8Array(4)).catch((e: unknown) => (e as Error).name);
  const old = c!.byobRequest!;
  second.releaseLock();
  const third = s.getReader();
  const p = third.read();
  (old.view as Uint8Array)[0] = 42;
  old.respond(1);
  c!.enqueue(new Uint8Array([43]));
  console.log("byob-default", await released, (await p).value![0], (await third.read()).value![0]);
  await third.cancel();
}
main();
