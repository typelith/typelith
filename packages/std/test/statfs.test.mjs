// statfs and statfsSync say what Node says of the same file system.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { StatFs, statfs as hostAsync, statfsSync as hostSync } from "../../host-node/src/lith/fs.mjs";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

const source = `
import { StatFs, statfs, statfsSync } from "lith:fs";
export async function run() {
  const bad = statfs(new URL("https://example.org/"));
  if (!await bad.then(() => false, (e: unknown) => e instanceof TypeError)) throw new Error("expected a rejected statfs");
  for (const path of [".", "file"]) {
    const results = [statfsSync(path), await statfs(path)];
    for (const result of results) if (!(result instanceof StatFs)) throw new Error("expected StatFs");
    console.log(JSON.stringify(results));
  }
  try { statfsSync("missing"); } catch (e) { console.log((e as Error).message); }
  try { await statfs("missing"); } catch (e) { console.log((e as Error).message); }
}
`;
const cwd = mkdtempSync(join(tmpdir(), "statfs-"));
after(() => rmSync(cwd, { recursive: true, force: true }));
writeFileSync(join(cwd, "file"), "x");

it("the reference host exports the constructor of both results", async () => {
  for (const result of [hostSync(cwd), await hostAsync(cwd)]) assert.ok(result instanceof StatFs);
});

for (const mode of ["dev", "release"]) it(`as in Node (${mode})`, () => {
  const out = caseBinary({ room: source }, { args: mode === "release" ? ["--release"] : [] }).run("room", { cwd }).trimEnd().split("\n");
  const node = statfsSync(cwd);
  for (const said of out.slice(0, 2).flatMap(line => JSON.parse(line))) {
    // What is free changes while others write.
    const near = (a, b) => Math.abs(a - b) * node.bsize < 2 ** 34;
    if (process.platform === "linux") assert.equal(said.type, node.type);
    assert.deepEqual([said.bsize, said.blocks, Object.keys(said).join()], [node.bsize, node.blocks, "type,bsize,blocks,bfree,bavail,files,ffree"]);
    assert.ok(near(said.bavail, node.bavail) && near(said.bfree, node.bfree) && said.bavail > 0, JSON.stringify([said, node]));
  }
  assert.deepEqual(out.slice(2), Array(2).fill("ENOENT: no such file or directory, statfs 'missing'"));
});
