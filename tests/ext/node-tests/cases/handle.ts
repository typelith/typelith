// Reference: test/parallel/test-fs-promises-file-handle-read.js, test-fs-promises-file-handle-write.js
const enc = new TextEncoder();
fs.writeFileSync(p("f"), "0123456789");
const text = (b: Uint8Array): string => Array.from(b).join(",");
await checkAsync("read sequential", async () => {
  const h = await fs.open(p("f"));
  const b = new Uint8Array(4);
  const out: string[] = [];
  for (let i = 0; i < 4; i++) { const r = await h.read(b); out.push(r.bytesRead + ":" + text(b)); }
  await h.close();
  return out;
});
await checkAsync("positional does not move", async () => {
  const h = await fs.open(p("f"));
  const b = new Uint8Array(3);
  await h.read(b, 0, 3, 5);
  const first = text(b);
  await h.read(b, 0, 3);
  await h.close();
  return [first, text(b)];
});
await checkAsync("offset window", async () => {
  const h = await fs.open(p("f"));
  const b = new Uint8Array(6);
  const r = await h.read(b, 2, 3, 1);
  await h.close();
  return r.bytesRead + " " + text(b);
});
await checkAsync("past end", async () => { const h = await fs.open(p("f")); const r = await h.read(new Uint8Array(4), 0, 4, 100); await h.close(); return r.bytesRead; });
await checkAsync("write gap", async () => {
  const h = await fs.open(p("g"), "w");
  await h.write(enc.encode("end"), 0, 3, 5);
  await h.write(enc.encode("ab"));
  await h.sync();
  await h.datasync();
  await h.close();
  return text(fs.readFileSync(p("g")));
});
await checkAsync("append ignores position", async () => {
  const h = await fs.open(p("f"), "a+");
  await h.write(enc.encode("X"), 0, 1, 0);
  await h.close();
  return fs.readFileSync(p("f"), "utf8");
});
await checkAsync("write on read handle", async () => { const h = await fs.open(p("f"), "r"); try { await h.write(enc.encode("z")); return "no error"; } finally { await h.close(); } });
await checkAsync("read on write handle", async () => { const h = await fs.open(p("g"), "w"); try { await h.read(new Uint8Array(1)); return "no error"; } finally { await h.close(); } });
await checkAsync("after error still usable", async () => {
  const h = await fs.open(p("f"), "r");
  try { await h.write(enc.encode("z")); } catch {}
  const r = await h.read(new Uint8Array(2), 0, 2, 0);
  await h.close();
  return r.bytesRead;
});
await checkAsync("read after close", async () => { const h = await fs.open(p("f")); await h.close(); return await h.read(new Uint8Array(1)); });
await checkAsync("write after close", async () => { const h = await fs.open(p("f"), "r+"); await h.close(); return await h.write(new Uint8Array(1)); });
await checkAsync("close twice", async () => { const h = await fs.open(p("f")); await h.close(); await h.close(); return "ok"; });
await checkAsync("open dir for write", async () => await fs.open(dir, "w"));
await checkAsync("read dir handle", async () => { const h = await fs.open(dir, "r"); try { await h.read(new Uint8Array(1)); return "no error"; } finally { await h.close(); } });
await checkAsync("numeric flags", async () => {
  const h = await fs.open(p("n"), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  await h.write(enc.encode("num"));
  await h.close();
  return fs.readFileSync(p("n"), "utf8");
});
await checkAsync("nofollow", async () => { fs.symlinkSync("n", p("nl")); return await fs.open(p("nl"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); });
