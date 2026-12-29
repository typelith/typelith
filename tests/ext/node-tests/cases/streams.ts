// Reference: test/parallel/test-fs-read-stream.js, test-fs-write-stream.js (ours are Web Streams; only content and errors are checked)
const data = new Uint8Array(200000);
for (let i = 0; i < data.length; i++) data[i] = i % 251;
fs.writeFileSync(p("f"), data);
async function drain(name: string, chunkSize?: number): Promise<string> {
  let total = 0, sum = 0, max = 0;
  for await (const c of fs.readStream(p(name), chunkSize === undefined ? undefined : { chunkSize })) {
    total += c.length;
    max = Math.max(max, c.length);
    for (let i = 0; i < c.length; i++) sum = (sum + (c[i] ?? 0)) | 0;
  }
  return total + " " + sum + " " + max;
}
await checkAsync("default chunks", async () => await drain("f"));
await checkAsync("small chunks", async () => await drain("f", 7000));
await checkAsync("missing", async () => await drain("nope"));
await checkAsync("directory", async () => await drain("."));
await checkAsync("empty", async () => { fs.writeFileSync(p("e"), ""); return await drain("e"); });
await checkAsync("cancel early", async () => {
  const r = fs.readStream(p("f"), { chunkSize: 10 }).getReader();
  const first = await r.read();
  await r.cancel();
  fs.unlinkSync(p("f"));
  return first.value?.length;
});
await checkAsync("write stream", async () => {
  const w = fs.writeStream(p("w")).getWriter();
  await w.write(new Uint8Array([1, 2]));
  await w.write(new Uint8Array([3]));
  await w.close();
  return Array.from(fs.readFileSync(p("w"))).join(",");
});
await checkAsync("append stream", async () => {
  const w = fs.writeStream(p("w"), { append: true }).getWriter();
  await w.write(new Uint8Array([4]));
  await w.close();
  return Array.from(fs.readFileSync(p("w"))).join(",");
});
await checkAsync("write into missing dir", async () => {
  const w = fs.writeStream(p("no/w")).getWriter();
  await w.write(new Uint8Array([1]));
  await w.close();
  return "no error";
});
await checkAsync("abort keeps written", async () => {
  const w = fs.writeStream(p("ab")).getWriter();
  await w.write(new Uint8Array([7, 7]));
  await w.abort(new Error("stop"));
  return fs.statSync(p("ab")).size;
});
