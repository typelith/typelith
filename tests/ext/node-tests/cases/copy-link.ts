// Reference: test/parallel/test-fs-copyfile.js, test-fs-link.js
const big = new Uint8Array(3 * 1024 * 1024 + 7);
for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 11)) & 255;
fs.writeFileSync(p("big"), big);
const sum = (n: string): string => { const b = fs.readFileSync(p(n)); let h = 0; for (let i = 0; i < b.length; i++) h = (Math.imul(h, 131) + (b[i] ?? 0)) | 0; return b.length + " " + h; };
check("copy", () => { fs.copyFileSync(p("big"), p("c1")); return sum("c1") === sum("big"); });
check("copy onto longer", () => { fs.writeFileSync(p("small"), "s"); fs.copyFileSync(p("small"), p("c1")); return sum("c1"); });
check("copy onto self", () => fs.copyFileSync(p("big"), p("big")));
check("self intact", () => sum("big"));
fs.linkSync(p("big"), p("hard"));
check("copy onto own hard link", () => fs.copyFileSync(p("big"), p("hard")));
check("hard intact", () => sum("hard"));
fs.symlinkSync("big", p("soft"));
check("copy onto own symlink", () => fs.copyFileSync(p("big"), p("soft")));
check("soft intact", () => sum("big"));
check("nlink", () => fs.statSync(p("big")).nlink);
check("same inode", () => fs.statSync(p("big")).ino === fs.statSync(p("hard")).ino);
check("write seen by link", () => { fs.writeFileSync(p("hard"), "new"); return fs.readFileSync(p("big"), "utf8"); });
// No check of an atomic write over a hard link or a read-only file: `atomic` is ours, Node ignores it and is no reference.
await checkAsync("p copy", async () => { await fs.copyFile(p("big"), p("c2")); return sum("c2"); });
await checkAsync("p copy onto self", async () => await fs.copyFile(p("big"), p("big")));
check("still intact", () => fs.readFileSync(p("big"), "utf8"));
