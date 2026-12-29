// Reference: test/parallel/test-fs-write-file-buffer.js, test-fs-read-file-sync.js
const bytes = (): string => Array.from(fs.readFileSync(p("f"))).join(",");
check("bom write", () => { fs.writeFileSync(p("f"), "\ufeffhi"); return bytes(); });
check("bom read", () => Array.from(fs.readFileSync(p("f"), "utf8")).map(c => c.codePointAt(0)));
check("lone surrogate", () => { fs.writeFileSync(p("f"), "a\ud800b\udc00"); return bytes(); });
check("pair across concat", () => { fs.writeFileSync(p("f"), "\ud83d" + "\ude00"); return bytes(); });
check("invalid utf8", () => { fs.writeFileSync(p("f"), new Uint8Array([0x61, 0xff, 0xc0, 0xaf, 0xed, 0xa0, 0x80, 0xf4, 0x90, 0x80, 0x80, 0xe4, 0xb8])); return Array.from(fs.readFileSync(p("f"), "utf8")).map(c => c.codePointAt(0)); });
check("subarray", () => { fs.writeFileSync(p("f"), new Uint8Array([1, 2, 3, 4, 5]).subarray(1, 4)); return bytes(); });
check("empty", () => { fs.writeFileSync(p("f"), ""); return fs.statSync(p("f")).size + " " + fs.readFileSync(p("f"), "utf-8").length; });
check("append bytes", () => { fs.appendFileSync(p("f"), new Uint8Array([9])); fs.appendFileSync(p("f"), "é"); return bytes(); });
check("options object", () => fs.readFileSync(p("f"), { encoding: null }).length);
await checkAsync("async text", async () => (await fs.readFile(p("f"), { encoding: "utf8" })).length);
check("read is a copy", () => { const a = fs.readFileSync(p("f")); a[0] = 77; return bytes(); });
check("url path", () => fs.readFileSync(new URL("file://" + p("f"))).length);
check("url percent", () => { fs.writeFileSync(new URL("file://" + dir + "/a%20b%23"), "u"); return fs.existsSync(p("a b#")); });
check("url bad scheme", () => fs.readFileSync(new URL("http://x/y")));
check("url encoded slash", () => fs.readFileSync(new URL("file://" + dir + "/a%2Fb")));
