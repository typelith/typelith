// lith:path vs node:path posix (basename / extname / parse / format); expected output is Node's.
import { basename, extname, format, parse } from "lith:path";

const inputs: string[] = ["", ".", "..", "...", "/", "//", "a", "a.b", "a.b.c", "a.tar.gz", ".bashrc", ".bashrc.bak", ".a.b", "a.", "a..", "a/.", "a/..", "/a/b/c.txt", "/a/b/c.txt/", "/a/b.d/c", "a/b.d/", "dir.d/file", "file.", "/.hidden", "/.hidden.ext", "//a", "//a//b.c//", "a b.c d", "x.y/.z", "x.y/.z.w", "..a", "a..b", "/a/b/", "./a.b", "../a.b", " "];
for (const p of inputs) {
  const o = parse(p);
  console.log(JSON.stringify(p), "base=" + JSON.stringify(basename(p)), "ext=" + JSON.stringify(extname(p)), JSON.stringify(o), "fmt=" + JSON.stringify(format(o)));
}
const sfx: string[][] = [["a.js", ".js"], ["a.js", "js"], ["a.js", "a.js"], ["/x/a.js", ".js"], ["/x/a.js/", ".js"], ["a.js", "x.js"], ["a.js.js", ".js"], ["a", "a"], ["a", ""], ["", "a"], ["/", "/"], ["a/b", "b"], ["a/b/", "b"], ["aaa", "aa"], ["xaa", "aa"], ["a.js", "longer-than-path.js"], ["abc", "bc"], ["abc", "c"], ["/a/b/c", "/c"], ["foo.tar.gz", ".gz"], [".js", ".js"], ["x.js", "x.js"]];
for (const x of sfx) console.log(JSON.stringify(x[0]), JSON.stringify(x[1]), JSON.stringify(basename(x[0]!, x[1]!)));
console.log(JSON.stringify(basename("/a/b.txt", undefined)));
const fm: { root?: string; dir?: string; base?: string; name?: string; ext?: string }[] = [{}, { root: "/" }, { root: "/", base: "a" }, { dir: "/x", base: "a.b" }, { dir: "/x", name: "a", ext: ".b" }, { name: "a", ext: ".b" }, { root: "/", dir: "/", base: "z" }, { root: "/", name: "n" }, { dir: "d" }, { dir: "d", root: "/", base: "b", name: "ignored", ext: ".ignored" }, { ext: ".x" }, { name: "n" }, { dir: "", base: "b" }, { dir: "a/", base: "b" }, { root: "", dir: "/r", base: "q" }];
for (const f of fm) console.log(JSON.stringify(f), JSON.stringify(format(f)));
console.log(JSON.stringify(basename("dir/x/", "yx")));
console.log(JSON.stringify(basename("//", "x")));
console.log(JSON.stringify(parse("/..")));
