// Reference: test/parallel/test-fs-chmod.js, test-fs-access.js. Run as an ordinary user (root or uid 0 in a userns can read mode 000 files).
fs.writeFileSync(p("probe"), "x");
fs.chmodSync(p("probe"), 0);
let privileged = true;
try { fs.readFileSync(p("probe")); } catch { privileged = false; }
if (privileged) throw new Error("permission checks are empty when run with DAC override (root, or uid 0 of a user namespace)");
fs.rmSync(p("probe"));
fs.writeFileSync(p("f"), "x");
fs.mkdirSync(p("d"));
fs.writeFileSync(p("d/inner"), "y");
check("chmod 000", () => fs.chmodSync(p("f"), 0));
check("mode", () => fs.statSync(p("f")).mode & 0o7777);
check("read denied", () => fs.readFileSync(p("f")));
check("write denied", () => fs.writeFileSync(p("f"), "z"));
check("append denied", () => fs.appendFileSync(p("f"), "z"));
check("exists still", () => fs.existsSync(p("f")));
check("copy denied", () => fs.copyFileSync(p("f"), p("copy")));
check("copy not made", () => fs.existsSync(p("copy")));
check("chmod 400", () => fs.chmodSync(p("f"), 0o400));
check("read ok", () => fs.readFileSync(p("f"), "utf8"));
check("write still denied", () => fs.writeFileSync(p("f"), "z"));
// No check of an atomic write over a read-only file: `atomic` is ours, Node ignores it and is no reference.
check("unlink readonly file", () => fs.unlinkSync(p("f")));
check("dir 500", () => fs.chmodSync(p("d"), 0o500));
check("create denied", () => fs.writeFileSync(p("d/new"), "z"));
check("unlink denied", () => fs.unlinkSync(p("d/inner")));
check("rename out denied", () => fs.renameSync(p("d/inner"), p("moved")));
check("mkdir denied", () => fs.mkdirSync(p("d/sub")));
check("dir 000", () => fs.chmodSync(p("d"), 0));
check("readdir denied", () => fs.readdirSync(p("d")));
check("stat inside denied", () => fs.statSync(p("d/inner")));
check("exists inside", () => fs.existsSync(p("d/inner")));
await checkAsync("p readdir denied", async () => await fs.readdir(p("d")));
await checkAsync("p read denied", async () => await fs.readFile(p("d/inner")));
check("restore", () => fs.chmodSync(p("d"), 0o700));
check("inner kept", () => fs.readFileSync(p("d/inner"), "utf8"));
