// copyFile and copyFileSync onto the file itself, by any of its names: nothing is lost, as in Node.
import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const source = (fs) => `
import { copyFile, copyFileSync } from ${JSON.stringify(fs)};
export async function run() {
  for (const to of ["a", "./a", "hard", "soft", "other"]) {
    copyFileSync("a", to);
    copyFileSync(to, "a");
    ${fs === "node:fs" ? "await promises.copyFile" : "await copyFile"}("a", to);
  }
  try { copyFileSync("missing", "missing"); } catch (e) { console.log((e as Error).message); }
  try { copyFileSync("a", "none/b"); } catch (e) { console.log((e as Error).message); }
}
`;
const nodeSource = source("node:fs").replace("copyFile, ", "promises, ");
const auto = (fs) => `
import { copyFile, copyFileSync } from ${JSON.stringify(fs)};
export async function run() {
  copyFileSync("a", "b", { reflink: "auto", exclusive: true });
  await copyFile("a", "c", { reflink: "auto" });
  try { copyFileSync("a", "existing", { reflink: "auto", exclusive: true }); }
  catch (e) { console.log((e as Error).message); }
  try { await copyFile("a", "existing", { reflink: "auto", exclusive: true }); }
  catch (e) { console.log((e as Error).message); }
}
`;
const TEXT = "contents\n".repeat(10000);

const root = mkdtempSync(join(tmpdir(), "copy-file-"));
after(() => rmSync(root, { recursive: true, force: true }));
const skip = process.platform === "win32" ? "symbolic links and modes" : false;

for (const mode of ["dev", "release", "node"]) describe(mode, () => {
  const cases = mode === "node"
    ? caseBinary({ copy: nodeSource, auto: auto(new URL("../../host-node/src/lith/fs.mjs", import.meta.url).href) })
    : caseBinary({ copy: source("lith:fs"), auto: auto("lith:fs") }, { args: mode === "release" ? ["--release"] : [] });
  it("copies independently and honors exclusive creation with reflink auto", () => {
    const cwd = mkdtempSync(join(root, mode));
    writeFileSync(join(cwd, "a"), TEXT, { mode: 0o640 });
    writeFileSync(join(cwd, "c"), TEXT + "extra");
    writeFileSync(join(cwd, "existing"), "untouched");
    const out = mode === "node" ? cases.node("auto", { cwd }) : cases.run("auto", { cwd });
    assert.equal(out, "EEXIST: file already exists, copyfile 'a' -> 'existing'\n".repeat(2));
    assert.equal(readFileSync(join(cwd, "existing"), "utf8"), "untouched");
    for (const name of ["b", "c"]) {
      assert.equal(readFileSync(join(cwd, name), "utf8"), TEXT);
      assert.equal(statSync(join(cwd, name)).mode & 0o777, statSync(join(cwd, "a")).mode & 0o777);
      writeFileSync(join(cwd, name), "changed");
      assert.equal(readFileSync(join(cwd, "a"), "utf8"), TEXT);
    }
  });
  it("keeps every name's contents and mode", { skip }, () => {
    const cwd = mkdtempSync(join(root, mode));
    writeFileSync(join(cwd, "a"), TEXT);
    chmodSync(join(cwd, "a"), 0o640);
    linkSync(join(cwd, "a"), join(cwd, "hard"));
    symlinkSync("a", join(cwd, "soft"));
    writeFileSync(join(cwd, "other"), "longer than nothing");
    const out = mode === "node" ? cases.node("copy", { cwd }) : cases.run("copy", { cwd });
    assert.equal(out, "ENOENT: no such file or directory, copyfile 'missing' -> 'missing'\nENOENT: no such file or directory, copyfile 'a' -> 'none/b'\n");
    for (const name of ["a", "hard", "soft", "other"]) assert.equal(readFileSync(join(cwd, name), "utf8") === TEXT, true, name);
    assert.equal(statSync(join(cwd, "a")).mode & 0o777, 0o640);
    assert.equal(statSync(join(cwd, "a")).ino, statSync(join(cwd, "hard")).ino);
  });
});
