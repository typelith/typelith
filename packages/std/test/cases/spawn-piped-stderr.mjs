// spawnPiped has no way to read the child's stderr, so it does not make a pipe of it: a type error natively, a TypeError on the Node host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

import { nativeLith } from "../../../../tools/lib/native-lith.mjs";

const NAME = "spawn-piped-stderr";
const host = new URL("../../../host-node/src/lith/process.mjs", import.meta.url).href;
const allowed = (from) => `import { spawnPiped } from ${JSON.stringify(from)};
export function run() {
  for (const stderr of ["inherit", "ignore"] as const) {
    const child = spawnPiped("sh", ["-c", "echo said >&2; echo answer"], { stderr });
    console.log(new TextDecoder().decode(child.readExactSync(6)), child.waitSync().status);
  }
}
`;
const refused = (from) => `import { spawnPiped } from ${JSON.stringify(from)};
spawnPiped("sh", ["-c", "echo started > started; head -c 1000000 /dev/zero >&2; echo answer"], { stderr: "pipe" }).readExactSync(6);
`;
export const cases = { [NAME]: allowed("lith:process") };

export function tests(c) {
  const root = mkdtempSync(join(tmpdir(), "spawn-piped-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => { writeFileSync(join(root, name), text); return join(root, name); };
  const onNode = (name, text) => spawnSync(process.execPath, ["--no-warnings", write(name, text)], { cwd: root, encoding: "utf8", timeout: 20000 });

  it("spawnPiped refuses a stderr pipe before it starts the child", () => {
    const check = spawnSync(nativeLith(), ["check", write("refused.ts", refused("lith:process"))], { encoding: "utf8" });
    assert.notEqual(check.status, 0);
    assert.match(check.stderr, /TS2322.*"pipe"/);
    const run = onNode("refused-node.ts", refused(host));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /TypeError: spawnPiped: stderr must be "inherit" or "ignore", not "pipe"/);
    assert.ok(!existsSync(join(root, "started")));
  });
  it("spawnPiped inherits or ignores stderr", () => {
    for (const r of [c.spawn(NAME, { cwd: root }), onNode("allowed-node.ts", allowed(host) + "run();\n")]) {
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, "answer 0\nanswer 0\n", "said\n"]);
    }
  });
}
