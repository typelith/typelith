// lith's fs.glob against live Node 26 (fs.globSync / fs.promises.glob) on one fixture tree.
// fs/glob.ts is loaded under Node with its lith:internal:system / path / Dirent imports shimmed onto node:fs;
// the walk, pattern compiler and exclude logic under test are the real source.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const shims = {
  "lith:internal:system": `
    import fs from "node:fs";
    export const Os = { platform: () => process.platform };
    const batch = (p) => ({ entries: fs.readdirSync(p, { withFileTypes: true }) });
    export const Fs = {
      readDirectoryEntriesSync: batch,
      readDirectoryEntries: async (p) => ({ entries: await fs.promises.readdir(p, { withFileTypes: true }) }),
    };`,
  "./dirents.js": `
    import { Dirent } from "../lith/fs.js";
    export function* decodeDirents(batch, p) {
      for (const e of batch.entries) yield new Dirent(e.name, p, e.isFile(), e.isDirectory(), e.isSymbolicLink());
    }`,
  "../lith/fs.js": `
    export { statSync } from "node:fs";
    export class Dirent {
      #f; #d; #l;
      constructor(name, parentPath, f, d, l) { this.name = name; this.parentPath = parentPath; this.#f = f; this.#d = d; this.#l = l; }
      isFile() { return this.#f; } isDirectory() { return this.#d; } isSymbolicLink() { return this.#l; }
    }`,
  "../url/file-url.js": `
    import { fileURLToPath } from "node:url";
    export const __pathOf = (p) => typeof p === "string" ? p : fileURLToPath(p);`,
  "../lith/path.js": `
    import path from "node:path";
    import { fileURLToPath } from "node:url";
    export const join = (...a) => path.posix.join(...a);
    export const resolve = (...a) => path.resolve(...a);
    export const basename = (p) => path.basename(p);
    export const dirname = (p) => path.dirname(p);
    export { fileURLToPath };`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(shims, specifier)) {
      if (specifier === "./dirents.js" && !context.parentURL?.endsWith("fs/glob.ts")) return next(specifier, context);
      return { url: "data:text/javascript," + encodeURIComponent(shims[specifier].replaceAll('"../lith/fs.js"', '"lith-shim:fs"')), shortCircuit: true };
    }
    if (specifier === "lith-shim:fs") return { url: "data:text/javascript," + encodeURIComponent(shims["../lith/fs.js"]), shortCircuit: true };
    return next(specifier, context);
  },
});
const lith = await import("../src/fs/glob.ts");
hooks.deregister();

const files = ["a.txt", "b.txt", "c.js", "]x", "a]b", "x*y", "x[y", "[a-", "[]", "[!]", "!a", "-.txt", "sub/a.txt", "sub/b.js", "sub/deep/c.txt", "sub/deep/d.md", "other/a.txt", ".hid/a.txt", ".dot"];
let T, root, sub;
before(() => {
  T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fsglob-")));
  root = path.join(T, "R");
  sub = path.join(root, "sub");
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), ""); }
  fs.symlinkSync("sub", path.join(root, "link"));
});
after(() => fs.rmSync(T, { recursive: true, force: true }));

// Paths and Dirents are normalized: the fixture root becomes "<R>", its parent "<T>".
const sanitize = (s) => s.replaceAll(root, "<R>").replaceAll(T, "<T>");
const norm = (x) => typeof x === "string" ? sanitize(x)
  : { name: sanitize(x.name), parentPath: sanitize(x.parentPath), kind: x.isDirectory() ? "dir" : x.isFile() ? "file" : "other" };
const key = (x) => JSON.stringify(x);
const sorted = (list) => list.map(norm).sort((a, b) => key(a) < key(b) ? -1 : 1);
const outcome = (fn) => { try { return { ok: sorted(fn()) }; } catch (e) { return { throws: e?.constructor?.name }; } };
const outcomeAsync = async (iter) => { try { const out = []; for await (const x of iter()) out.push(x); return { ok: sorted(out) }; } catch (e) { return { throws: e?.constructor?.name }; } };

function same(title, pattern, options = () => ({})) {
  const opts = () => ({ cwd: root, ...options() });
  test(title, async () => {
    const truth = outcome(() => fs.globSync(pattern, opts()));
    assert.deepEqual(outcome(() => lith.globSync(pattern, opts())), truth, "globSync");
    assert.deepEqual(await outcomeAsync(() => lith.glob(pattern, opts())), truth, "glob");
    assert.deepEqual(await outcomeAsync(() => fs.promises.glob(pattern, opts())), truth, "node sync/async truth agree");
  });
}

// 1. Character classes (POSIX / minimatch): negation, leading ']', escapes, ranges, '/' and '**' inside brackets.
for (const p of ["[!a]*.txt", "[^a]*.txt", "[a-c].txt", "[]a]*", "[]x]*", "[!]]*", "[!]x]*", "[a\\]]*", "[a\\]", "[\\]]*", "[\\!a]*",
  "x[*]y", "[*]", "x[[]y", "[[]", "[a-", "[]", "[!]", "[**]", "[*/]*", "a[/]b", "a[b/c]*", "*[/]*", "[a-c/]*",
  "sub/[a-b].*", "sub/**/[!a].*", "**/[!a].*", "[[:alpha:]].txt", "[a\\-c].txt", "x\\*y", "x\\[y", "x[y"]) {
  same(`class ${p}`, p);
}
same("class pattern array with class and brace", ["[]a]*", "{sub,other}/[a].txt"]);

// 2. exclude as a pattern array: relative to cwd, normalized, './' and '../' prefixes.
for (const ex of [["sub"], ["sub/**"], ["**/a.txt"], ["a.txt"], ["./sub"], ["sub/"], ["./a.txt"], ["other", "sub/deep"], ["[!s]*"], ["{sub,other}"], ["sub/../other"], ["**"]]) {
  same(`exclude array ${JSON.stringify(ex)} on **/*.txt`, "**/*.txt", () => ({ exclude: ex }));
}
same("exclude array with ../ pattern", "../**/a.txt", () => ({ cwd: sub, exclude: ["../other"] }));
same("exclude array ../other with ../*/a.txt", "../*/a.txt", () => ({ cwd: sub, exclude: ["../other"] }));
same("exclude array on ** keeps non-excluded dirs", "**", () => ({ exclude: ["sub"] }));
same("exclude array withFileTypes", "**/*.txt", () => ({ exclude: ["sub"], withFileTypes: true }));
same("absolute pattern with relative exclude", "nope/x", () => ({ exclude: ["sub"] }));

// 3. exclude as a function: what the callback is passed (names for entries, Dirents with absolute parentPath when
//    withFileTypes) decides what a predicate can match, so outcomes must agree for name- and Dirent-based predicates.
for (const [title, mk] of [
  ["name a.txt", () => (p) => p === "a.txt"],
  ["path sub/a.txt", () => (p) => p === "sub/a.txt"],
  ["directory name sub", () => (p) => p === "sub"],
  ["directory path sub/deep", () => (p) => p === "sub/deep"],
  ["startsWith sub", () => (p) => typeof p === "string" && p.startsWith("sub")],
]) {
  same(`exclude fn ${title} on **/*.txt`, "**/*.txt", () => ({ exclude: mk() }));
  same(`exclude fn ${title} on sub/**`, "sub/**", () => ({ exclude: mk() }));
}
for (const pattern of ["*.txt", "sub/*", "*/a.txt", "sub/*/*"]) {
  same(`exclude fn name on plain pattern ${pattern}`, pattern, () => ({ exclude: (p) => p === "a.txt" || p === "sub" || p === "sub/deep" }));
  same(`exclude fn Dirent on plain pattern ${pattern}`, pattern, () => ({ withFileTypes: true, exclude: (d) => d.name === "a.txt" || d.name === "sub" }));
}
same("exclude fn relative path with ../ pattern", "../*/a.txt", () => ({ cwd: sub, exclude: (p) => p === "../other" }));
same("exclude fn Dirent name, withFileTypes", "**/*.txt", () => ({ withFileTypes: true, exclude: (d) => d.name === "a.txt" }));
same("exclude fn Dirent parentPath, withFileTypes", "**/*.txt", () => ({ withFileTypes: true, exclude: (d) => d.parentPath === sub }));
same("exclude fn Dirent directory, withFileTypes", "**/*.txt", () => ({ withFileTypes: true, exclude: (d) => d.name === "deep" && d.isDirectory() }));

for (const [pattern, cwdName] of [["**/*.txt", "R"], ["sub/**", "R"], ["../*/a.txt", "sub"], ["*.txt", "R"], ["sub/*", "R"], ["*/a.txt", "R"]]) {
  for (const typed of [false, true]) {
    test(`exclude fn arguments ${pattern} typed=${typed} come from Node's coordinate system`, () => {
      const cwd = cwdName === "R" ? root : sub;
      const record = (seen) => (p) => { seen.add(typed ? key(norm(p)) : sanitize(String(p))); return false; };
      const truth = new Set(); fs.globSync(pattern, { cwd, withFileTypes: typed, exclude: record(truth) });
      const mine = new Set(); lith.globSync(pattern, { cwd, withFileTypes: typed, exclude: record(mine) });
      for (const arg of mine) assert.ok(truth.has(arg), `lith passed ${arg}; Node passes only ${[...truth].sort().join(" | ")}`);
    });
  }
}

// 4. Directory roots, '.' / '..', and the Dirent of a directory hit.
for (const p of [".", "./", "..", "../", "sub", "sub/", "sub/.", "./sub", "**", "**/", "*/", "sub/..", "sub/../other", ".hid", ".hid/", "*", ".*", "other/.."]) {
  for (const typed of [false, true]) {
    same(`root ${JSON.stringify(p)} typed=${typed}`, p, () => ({ withFileTypes: typed }));
    same(`root ${JSON.stringify(p)} cwd=sub typed=${typed}`, p, () => ({ cwd: sub, withFileTypes: typed }));
  }
}
same("root ../sub from sub", "../sub", () => ({ cwd: sub, withFileTypes: true }));
same("root ../ from sub as plain path", "../", () => ({ cwd: sub }));
test("root ../../ from sub: lossless Dirent (Node 26 reports name '..' here, which cannot be joined back)", () => {
  const [d] = lith.globSync("../../", { cwd: sub, withFileTypes: true });
  assert.equal(path.join(d.parentPath, d.name), T);
  assert.deepEqual(lith.globSync("../../", { cwd: sub }), fs.globSync("../../", { cwd: sub }));
  const [n] = fs.globSync("../../", { cwd: sub, withFileTypes: true });
  assert.deepEqual([n.name, n.parentPath], ["..", path.dirname(T)], "Node's known-lossy answer; revisit if Node fixes it");
});
test("absolute dir pattern", async () => {
  const pattern = path.join(root, "sub") + "/*.txt";
  const o = { cwd: "/", withFileTypes: true };
  assert.deepEqual(outcome(() => lith.globSync(pattern, o)), outcome(() => fs.globSync(pattern, o)));
});

test("directory-root Dirent name and parentPath rebuild the matched path", () => {
  for (const pattern of ["sub", "sub/", "../", ".", ".."]) {
    for (const cwd of [root, sub]) {
      const files = lith.globSync(pattern, { cwd, withFileTypes: true });
      const truth = fs.globSync(pattern, { cwd, withFileTypes: true });
      assert.equal(files.length, truth.length, pattern);
      for (const d of files) {
        assert.ok(path.isAbsolute(d.parentPath), `${pattern}: parentPath ${d.parentPath} is absolute`);
        assert.ok(fs.statSync(path.join(d.parentPath, d.name)).isDirectory(), `${pattern}: ${d.parentPath} + ${d.name}`);
        assert.ok(!d.name.includes("/"), `${pattern}: name ${d.name}`);
      }
    }
  }
});

// 5. Cwd forms and a few more shapes that the character-class rewrite must not disturb.
same("cwd as file URL", "*.txt", () => ({ cwd: pathToFileURL(root) }));
same("braces with classes", "{a,b}.[!j]*");
same("hidden files need explicit dot", "*", () => ({ cwd: path.join(root) }));
same("dot-prefixed class pattern", "[.]*", () => ({}));
same("missing directory", "nope/*");
same("empty pattern", "");

// A written-out part goes through a symbolic link to a directory, a wildcard does not; braces expand ranges too.
for (const p of ["link/*.txt", "link/a.txt", "link/deep/*", "{link,other}/*.txt", "l*/a.txt", "*/a.txt", "**/c.txt",
  "{a..c}.*", "sub/{a..b..1}.*", "x{1..3}", "x{03..1}"]) same(`link and range ${p}`, p);

// past 2^53 a counting step changes nothing: refused instead of never ending
test("a brace range beyond the safe integers is refused", () => {
  assert.throws(() => lith.globSync("x{9007199254740992..9007199254740992}"), /out of bounds/);
});
