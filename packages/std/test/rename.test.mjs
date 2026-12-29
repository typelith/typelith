import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import * as host from "../../host-node/src/lith/fs.mjs";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const root = mkdtempSync(join(tmpdir(), "lith-rename-"));
after(() => rmSync(root, { recursive: true, force: true }));

const source = `
import * as fs from "lith:fs";
export async function run() {
  for (const suffix of ["", "/file"]) {
    const a = suffix === "" ? "a" : "dirA";
    const b = suffix === "" ? "b" : "dirB";
    if (suffix !== "") { fs.mkdirSync(a); fs.mkdirSync(b); }
    fs.writeFileSync(a + suffix, "one");
    fs.writeFileSync(b + suffix, "two");
    try { fs.renameSync(a, b, { replace: false }); } catch (e) { console.log((e as { code: string }).code); }
    try { await fs.rename(a, b, { replace: false }); } catch (e) { console.log((e as { code: string }).code); }
    console.log(fs.readFileSync(a + suffix, "utf8"), fs.readFileSync(b + suffix, "utf8"));
    fs.renameSync(a, "moved", { replace: false });
    try { await fs.rename(a, "new", { replace: false }); } catch (e) { console.log((e as { code: string }).code); }
    await fs.rename("moved", a, { replace: false });
    try { fs.exchangeSync("missing", b); } catch (e) { console.log((e as { code: string }).code); }
    try { await fs.exchange(a, "missing"); } catch (e) { console.log((e as { code: string }).code); }
    try { fs.exchangeSync(a, b); } catch (e) { console.log((e as { code: string }).code); }
    console.log(fs.readFileSync(a + suffix, "utf8"), fs.readFileSync(b + suffix, "utf8"));
    try { await fs.exchange(a, b); } catch (e) { console.log((e as { code: string }).code); }
    console.log(fs.readFileSync(a + suffix, "utf8"), fs.readFileSync(b + suffix, "utf8"));
  }
  fs.renameSync("a", "b");
  fs.writeFileSync("a", "three");
  await fs.rename("b", "a", { replace: true });
  console.log(fs.readFileSync("a", "utf8"));
}
`;

for (const mode of ["dev", "release"]) it(`atomic file and directory renames (${mode})`, () => {
  const cwd = mkdtempSync(join(root, mode));
  const cases = caseBinary({ rename: source }, { args: mode === "release" ? ["--release"] : [] });
  const swap = process.platform === "win32"
    ? ["ENOTSUP", "ENOTSUP", "ENOTSUP", "one two", "ENOTSUP", "one two"]
    : ["ENOENT", "ENOENT", "two one", "one two"];
  const expected = ["EEXIST", "EEXIST", "one two", "ENOENT", ...swap];
  assert.deepEqual(cases.run("rename", { cwd }).trimEnd().split("\n"), [...expected, ...expected, "one"]);
});

it("the Node reference host refuses unsupported operations without overwriting", async () => {
  const a = join(root, "a"), b = join(root, "b");
  writeFileSync(a, "one");
  writeFileSync(b, "two");
  assert.throws(() => host.renameSync(a, b, { replace: false }), { code: "ENOTSUP" });
  await assert.rejects(host.rename(a, b, { replace: false }), { code: "ENOTSUP" });
  assert.throws(() => host.exchangeSync(a, b), { code: "ENOTSUP" });
  await assert.rejects(host.exchange(a, b), { code: "ENOTSUP" });
  assert.equal(readFileSync(a, "utf8"), "one");
  assert.equal(readFileSync(b, "utf8"), "two");
});
