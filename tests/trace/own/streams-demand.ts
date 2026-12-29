async function main(): Promise<void> {
  const source = {
    n: 0,
    pull(c: ReadableStreamDefaultController<number>) {
      c.enqueue(++this.n);
      if (this.n === 18) c.close();
    },
  };
  const stream = new ReadableStream<number>(source, { highWaterMark: 0 });
  await Promise.resolve();
  console.log("idle", source.n);
  const reader = stream.getReader();
  const pending: Promise<ReadableStreamReadResult<number>>[] = [];
  for (let i = 0; i < 12; i++) pending.push(reader.read());
  for (let i = 0; i < 6; i++) console.log("prefix", (await pending[i]!).value);
  for (let i = 0; i < 7; i++) pending.push(reader.read());
  for (let i = 6; i < pending.length; i++) console.log("tail", (await pending[i]!).value);
  console.log("calls", source.n);
  const body = new ReadableStream<Uint8Array>({ type: "bytes" });
  const response = new Response(body);
  const byob = body.getReader({ mode: "byob" });
  try { response.clone(); } catch (e) { console.log("clone", (e as Error).name); }
  try { await response.bytes(); } catch (e) { console.log("consume", (e as Error).name); }
  const shared = new Uint8Array(new SharedArrayBuffer(4));
  const read = byob.read(shared);
  try { await read; } catch (e) { console.log("shared", (e as Error).name, shared.byteLength); }
  await byob.cancel();
}
main();
