async function main(): Promise<void> {
  const rs = new ReadableStream<number>({
    start(c) {
      c.enqueue(1);
      c.enqueue(2);
    },
    pull(c) {
      c.enqueue(3);
      c.close();
    },
  });
  const reader = rs.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    console.log("read", r.value);
  }
  reader.releaseLock();

  const chunks: string[] = [];
  const ws = new WritableStream<string>({
    write(chunk) {
      chunks.push(chunk);
    },
    close() {
      console.log("closed with", chunks.join(","));
    },
  });
  const w = ws.getWriter();
  await w.write("a");
  await w.write("b");
  await w.close();

  const ts = new TransformStream<number, string>({
    transform(chunk, c) {
      c.enqueue("<" + String(chunk * 2) + ">");
    },
  });
  const out: string[] = [];
  await ReadableStream.from([1, 2, 3]).pipeThrough(ts).pipeTo(new WritableStream<string>({ write(c) { out.push(c); } }));
  console.log(out.join(""));

  for await (const x of ReadableStream.from(["x", "y"])) console.log("iter", x);

  const [a, b] = ReadableStream.from([10, 20]).tee();
  const ra = a.getReader();
  const rb = b.getReader();
  console.log(JSON.stringify(await ra.read()), JSON.stringify(await rb.read()));

  const enc = new TextEncoderStream();
  const dec = new TextDecoderStream();
  let text = "";
  await ReadableStream.from(["héllo ", "wörld"]).pipeThrough(enc).pipeThrough(dec).pipeTo(new WritableStream<string>({ write(s) { text += s; } }));
  console.log(text);

  const q = new CountQueuingStrategy({ highWaterMark: 4 });
  console.log(q.highWaterMark, q.size("x"));
  const ac = new AbortController();
  ac.abort();
  console.log(ac.signal.aborted, (ac.signal.reason as DOMException).name);
}
main();
