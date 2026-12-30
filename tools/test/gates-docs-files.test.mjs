import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { brokenLinks, mdFiles, missingDocs } from "../gates/docs-files.mjs";

function repo(t, files, ignore = "out/\ntarget/\n") {
  const top = mkdtempSync(join(tmpdir(), "docs-gate-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const lab = join(top, "lith");
  for (const [path, text] of Object.entries({ ".gitignore": ignore, ...files })) {
    const file = join(path === ".gitignore" ? top : lab, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const git = (...a) => assert.equal(spawnSync("git", a, { cwd: top }).status, 0, a.join(" "));
  git("init", "-q");
  return { lab, add: () => git("add", "-A") };
}

it("an ignored build-output README with a broken link is not scanned; tracked docs are", t => {
  const r = repo(t, {
    "docs/a.md": "[ok](b.md)\n", "docs/b.md": "x\n",
    "out/toolchain/x/lib/lith/x/inspect-std/rt/README.md": "[gone](../../../../docs/rt-deletion-plan.md)\n",
  });
  r.add();
  assert.deepEqual(brokenLinks(r.lab), []);
  assert.deepEqual(mdFiles(r.lab).map(f => f.slice(r.lab.length + 1)), ["docs/a.md", "docs/b.md"]);
});

it("a broken link in a tracked doc still fails", t => {
  const r = repo(t, { "docs/a.md": "[gone](missing.md)\n", "out/x/README.md": "[ok](../../docs/a.md)\n" });
  r.add();
  assert.deepEqual(brokenLinks(r.lab), ["broken link: docs/a.md → missing.md"]);
});

it("a new doc that is not yet git-added (untracked, not ignored) is still checked", t => {
  const r = repo(t, { "docs/a.md": "x\n" });
  r.add();
  writeFileSync(join(r.lab, "docs/new.md"), "[gone](nowhere.md)\n");
  assert.deepEqual(brokenLinks(r.lab), ["broken link: docs/new.md → nowhere.md"]);
});

it("a tracked README under out remains in scope even when the directory becomes ignored", t => {
  const r = repo(t, { "out/README.md": "[gone](missing.md)" }, "");
  r.add();
  writeFileSync(join(r.lab, "../.gitignore"), "out/\n");
  assert.deepEqual(brokenLinks(r.lab), ["broken link: out/README.md → missing.md"]);
});

it("outside a git checkout it still skips out/ and target/ by name", t => {
  const top = mkdtempSync(join(tmpdir(), "docs-nogit-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  for (const [p, text] of Object.entries({ "docs/a.md": "[gone](x.md)\n", "out/r/README.md": "[gone](y.md)\n" })) {
    mkdirSync(dirname(join(top, p)), { recursive: true });
    writeFileSync(join(top, p), text);
  }
  assert.deepEqual(brokenLinks(top), ["broken link: docs/a.md → x.md"]);
});

it("a source that names a document which does not exist is a finding", t => {
  const r = repo(t, { "docs/a.md": "x\n", "tools/x.mjs": "// see docs/a.md\n// see docs/old/b.md\n", "tools/x.test.mjs": "// docs/c.md\n" });
  r.add();
  assert.deepEqual(missingDocs(r.lab), ["missing document: tools/x.mjs:2 names docs/old/b.md"]);
});

it("a link to a file of the repository on GitHub is checked like a relative one", t => {
  const at = "https://github.com/typelith/typelith/blob/main/";
  const r = repo(t, { "packages/a/README.md": `[there](${at}docs/a.md#part) [gone](${at}docs/b.md) [another](https://example.org/x.md)\n`, "docs/a.md": "a\n" });
  assert.deepEqual(brokenLinks(r.lab), [`broken link: packages/a/README.md → ${at}docs/b.md`]);
});
