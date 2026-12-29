// lith:path vs node:path posix (join / normalize / isAbsolute / dirname / sep / delimiter); expected output is Node's.
import { delimiter, dirname, isAbsolute, join, normalize, sep } from "lith:path";

const inputs: string[] = ["", ".", "..", "/", "//", "///", "a", "a/", "a//b", "/a/b/", "/a/b/..", "/a/b/../../..", "/../a", "../a", "../../a/b/..", "./a/./b/.", "a/b/../../..", "a/b/../../../..", "/a/../..", "//a//b//", "./", "../", ".hidden/", "a/./", "a/..", "a/../", "/.", "/..", "/a/.", "x/y/z/../../../..", "a\\b", " ", "a b/c d", "...", ".../a", "a/..../b", "~/x"];
for (const p of inputs) {
  console.log(JSON.stringify(p), "norm=" + JSON.stringify(normalize(p)), "dir=" + JSON.stringify(dirname(p)), "abs=" + isAbsolute(p));
}
const joins: string[][] = [[], [""], ["", ""], ["a"], ["a", "b"], ["a", "", "b"], ["/a", "b"], ["a", "/b"], ["a/", "/b/"], ["a", ".."], ["a", "../.."], ["/", ".."], ["/a", "../.."], ["..", "a"], [".", "."], ["", "/"], ["a", "b", "..", "c"], ["//a", "b"], ["a", "b/"], ["", "a", ""]];
for (const j of joins) console.log(JSON.stringify(j), JSON.stringify(join(...j)));
console.log(sep, delimiter);
