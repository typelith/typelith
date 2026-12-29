// Reference: test/parallel/test-fs-readdir-types.js, test-fs-readdir.js
for (const n of ["b", "a", "B", "Z", "_", "é", "中", "😀", "ﬀ", ".hidden", "with space", "new\nline"]) fs.writeFileSync(p(n), "");
fs.mkdirSync(p("sub"));
fs.symlinkSync("sub", p("ln-dir"));
fs.symlinkSync("gone", p("ln-gone"));
check("sync names", () => fs.readdirSync(dir).sort());
await checkAsync("async names", async () => (await fs.readdir(dir)).sort());
const kind = (e: fs.Dirent): string => e.name + ":" + (e.isFile() ? "f" : "") + (e.isDirectory() ? "d" : "") + (e.isSymbolicLink() ? "l" : "");
check("types", () => fs.readdirSync(dir, { withFileTypes: true }).map(kind).sort());
await checkAsync("async types", async () => (await fs.readdir(dir, { withFileTypes: true })).map(kind).sort());
check("parentPath", () => fs.readdirSync(dir, { withFileTypes: true })[0]?.parentPath === dir);
check("through link", () => fs.readdirSync(p("ln-dir")));
check("dangling", () => fs.readdirSync(p("ln-gone")));
