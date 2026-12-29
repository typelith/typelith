// Reference: test/parallel/test-fs-open-mode-mask.js, test-fs-write-file.js (new file permissions are limited by umask; existing files keep theirs)
const mode = (n: string): number => fs.statSync(p(n)).mode & 0o7777;
check("default file", () => { fs.writeFileSync(p("a"), ""); return mode("a"); });
check("default dir", () => { fs.mkdirSync(p("d")); return mode("d"); });
check("explicit 600", () => { fs.writeFileSync(p("b"), "", { mode: 0o600 }); return mode("b"); });
check("mode on existing ignored", () => { fs.writeFileSync(p("b"), "1", { mode: 0o755 }); return mode("b"); });
check("append mode", () => { fs.appendFileSync(p("c"), "1", { mode: 0o700 }); return mode("c"); });
check("mkdir mode", () => { fs.mkdirSync(p("e"), { mode: 0o700 }); return mode("e"); });
check("atomic new mode", () => { fs.writeFileSync(p("g"), "1", { atomic: true, mode: 0o640 }); return mode("g"); });
await checkAsync("open mode", async () => { const h = await fs.open(p("h"), "w", 0o500); await h.close(); return mode("h"); });
await checkAsync("p write mode", async () => { await fs.writeFile(p("i"), "", { mode: 0o711 }); return mode("i"); });
check("copy keeps mode", () => { fs.copyFileSync(p("b"), p("b2")); return mode("b2"); });
check("copy over takes mode", () => { fs.copyFileSync(p("b"), p("a")); return mode("a"); });
check("setgid-free chmod", () => { fs.chmodSync(p("a"), 0o1755); return mode("a"); });
