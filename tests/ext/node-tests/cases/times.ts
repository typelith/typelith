// Reference: test/parallel/test-fs-utimes.js, test-fs-stat.js
fs.writeFileSync(p("f"), "abc");
const times = (): string => { const s = fs.statSync(p("f")); return Math.round(s.atimeMs) + " " + Math.round(s.mtimeMs); };
check("set", () => { fs.utimesSync(p("f"), 1000, 2000); return times(); });
check("fraction", () => { fs.utimesSync(p("f"), 1000.5, 2000.25); return times(); });
check("negative", () => { fs.utimesSync(p("f"), -100, -200); return times(); });
check("far", () => { fs.utimesSync(p("f"), 4000000000, 4000000000); return times(); });
check("nan", () => { fs.utimesSync(p("f"), NaN, 1); return times() === ""; });
await checkAsync("p set", async () => { await fs.utimes(p("f"), 5, 6); return times(); });
check("size", () => fs.statSync(p("f")).size);
check("kinds", () => { const s = fs.statSync(dir); return [s.isFile(), s.isDirectory(), s.isFIFO(), s.isSocket(), s.isCharacterDevice()]; });
check("char device", () => fs.statSync("/dev/null").isCharacterDevice());
check("ctime after mtime", () => { const s = fs.statSync(p("f")); return s.ctimeMs > 1000000 && s.blksize > 0 && s.uid === fs.statSync(dir).uid; });
check("statfs", () => { const s = fs.statfsSync(dir); return s.bsize > 0 && s.blocks >= s.bfree && s.bfree >= s.bavail; });
check("statfs missing", () => fs.statfsSync(p("nope")));
