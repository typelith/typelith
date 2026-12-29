// Reference: test/parallel/test-fs-readdir-buffer.js, test-fs-whatwg-url.js (we have no Buffer paths, so only how the string interface handles non-UTF-8 names)
// The run has PATH=/nonexistent; mkdir and ln are not shell builtins.
function shell(script: string): number | null { return spawnSync("/bin/sh", ["-c", "PATH=$PATH:/usr/bin:/bin; " + script, "sh", dir]).status; }
check("make", () => shell("printf data > \"$1/$(printf 'n\\377m')\" && mkdir \"$1/sub\" && printf x > \"$1/sub/$(printf '\\200')\" && ln -s \"$(printf 'n\\377m')\" \"$1/ln\""));
const hex = (s: string): string => Array.from(s).map(c => (c.codePointAt(0) ?? 0).toString(16)).join(" ");
check("names", () => fs.readdirSync(dir).map(hex).sort());
check("dirent", () => fs.readdirSync(p("sub"), { withFileTypes: true }).map(e => hex(e.name) + " " + e.isFile()));
check("read lossy name", () => fs.readFileSync(p(fs.readdirSync(dir).filter(s => s.startsWith("n"))[0] ?? ""), "utf8"));
check("read through link", () => fs.readFileSync(p("ln"), "utf8"));
check("readlink", () => hex(fs.readlinkSync(p("ln"))));
check("realpath", () => hex(fs.realpathSync(p("ln")).split(dir).join("")));
check("lone surrogate name", () => { fs.writeFileSync(p("s\ud800t"), "1"); return fs.readdirSync(dir).map(hex).sort(); });
check("lone surrogate again", () => fs.readFileSync(p("s\ud800t"), "utf8"));
check("nul", () => fs.readFileSync(p("a") + "\0b"));
check("nul exists", () => fs.existsSync("a\0b"));
check("rm all", () => fs.rmSync(p("sub"), { recursive: true }));
check("gone", () => fs.existsSync(p("sub")));
