// Reference: test/parallel/test-fs-mkdir.js
const rel = (s: string | undefined): string | undefined => s?.split(dir).join("<d>");
check("first created", () => rel(fs.mkdirSync(p("a/b/c"), { recursive: true })));
check("again", () => rel(fs.mkdirSync(p("a/b/c"), { recursive: true })));
check("partly there", () => rel(fs.mkdirSync(p("a/b/d/e"), { recursive: true })));
check("trailing slash", () => rel(fs.mkdirSync(p("t") + "/", { recursive: true })));
check("dot dot", () => rel(fs.mkdirSync(dir + "/a/./b/../z", { recursive: true })));
check("plain returns", () => fs.mkdirSync(p("plain")));
fs.writeFileSync(p("file"), "x");
check("over file", () => fs.mkdirSync(p("file"), { recursive: true }));
check("under file", () => fs.mkdirSync(p("file/sub/more"), { recursive: true }));
check("empty", () => fs.mkdirSync("", { recursive: true }));
await checkAsync("p first created", async () => rel(await fs.mkdir(p("q/r/s"), { recursive: true })));
await checkAsync("p again", async () => rel(await fs.mkdir(p("q/r/s"), { recursive: true })));
await checkAsync("p concurrent same", async () => {
  const made = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(() => fs.mkdir(p("race/x/y/z"), { recursive: true })));
  return fs.statSync(p("race/x/y/z")).isDirectory() && made.length === 8;
});
