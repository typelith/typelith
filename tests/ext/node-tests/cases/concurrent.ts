// Reference: test/parallel/test-fs-write-file-sync.js neighbours test-fs-append-file.js, test-fs-promises-file-handle-write.js (concurrent writes)
const ids: number[] = [];
for (let i = 0; i < 200; i++) ids.push(i);
await checkAsync("append same file", async () => {
  await Promise.all(ids.map(i => fs.appendFile(p("log"), "line " + i + "\n")));
  const lines = fs.readFileSync(p("log"), "utf8").split("\n").filter(s => s !== "");
  return lines.length + " " + new Set(lines).size + " " + lines.every(s => /^line \d+$/.test(s));
});
await checkAsync("atomic same file", async () => {
  await Promise.all(ids.map(i => fs.writeFile(p("one"), String(i % 10).repeat(100000), { atomic: true })));
  const s = fs.readFileSync(p("one"), "utf8");
  return s.length + " " + /^(\d)\1*$/.test(s);
});
check("no temp files left", () => fs.readdirSync(dir).sort());
await checkAsync("many files", async () => {
  await Promise.all(ids.map(i => fs.writeFile(p("m" + i), "v" + i)));
  const back = await Promise.all(ids.map(i => fs.readFile(p("m" + i), "utf8")));
  return back.every((s, i) => s === "v" + i);
});
await checkAsync("handle positional", async () => {
  const h = await fs.open(p("pos"), "w+");
  const enc = new TextEncoder();
  await Promise.all(ids.map(i => h.write(enc.encode(String(i).padStart(4, "0")), 0, 4, i * 4)));
  const out = new Uint8Array(800);
  const r = await h.read(out, 0, 800, 0);
  await h.close();
  return r.bytesRead + " " + new TextDecoder().decode(out) === "800 " + ids.map(i => String(i).padStart(4, "0")).join("");
});
await checkAsync("wx race", async () => {
  const results = await Promise.allSettled(ids.slice(0, 20).map(i => fs.writeFile(p("excl"), String(i), { flag: "wx" })));
  return results.filter(r => r.status === "fulfilled").length + " " + results.filter(r => r.status === "rejected").length;
});
await checkAsync("mkdtemp distinct", async () => {
  const made = await Promise.all(ids.slice(0, 50).map(() => fs.mkdtemp(p("tmp-"))));
  return new Set(made).size + " " + made.every(s => s.length === p("tmp-").length + 6);
});
