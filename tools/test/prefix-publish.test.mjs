// Prefix assembly runs concurrently (two e2e-app-lapis tests ran `lith-native.mjs prefix` at once and one died with EEXIST on
// the bin/ld.lld symlink): every entry is published atomically (tools/build/prefix-publish.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { publishBuilt, publishLink, publishText } from "../build/prefix-publish.mjs";

const MODULE = new URL("../build/prefix-publish.mjs", import.meta.url).href;
const ENTRIES = ["bin/ld.lld", "bin/clang", "lib/lith/std", "lib/lith/tsconfig", "lib/libLLVM.so"];

// One assembly: every entry linked (to one of two targets, alternating, so links are also replaced while the other
// assembly reads and replaces them), a stamp written and an object built, `rounds` times over.
const assembly = `
  import { publishBuilt, publishLink, publishText } from ${JSON.stringify(MODULE)};
  import { writeFileSync } from "node:fs";
  import { join } from "node:path";
  const [prefix, rounds, start] = [process.argv[1], Number(process.argv[2]), Number(process.argv[3])];
  while (Date.now() < start) {}
  for (let i = 0; i < rounds; i++) {
    for (const entry of ${JSON.stringify(ENTRIES)}) publishLink(join("/opt/target", String(i % 2), entry), join(prefix, entry));
    publishText(join(prefix, "bin/lith-intl-datagen.id"), "id-" + (i % 2));
    publishBuilt(join(prefix, "lib/lith/lithalloc.o"), (temp) => writeFileSync(temp, "object-" + (i % 2)));
  }
`;

test("two prefix assemblies at once neither collide nor leave a temporary entry", { timeout: 60000 }, async (t) => {
  const prefix = mkdtempSync(join(tmpdir(), "prefix-publish-"));
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const start = Date.now() + 300;
  const runs = [0, 1].map(() => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", assembly, prefix, "300", String(start)], { stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    return once(child, "close").then(([code]) => ({ code, stderr }));
  });
  for (const { code, stderr } of await Promise.all(runs)) assert.equal(code, 0, stderr);
  for (const entry of ENTRIES) {
    assert.ok(lstatSync(join(prefix, entry)).isSymbolicLink(), entry);
    assert.match(readlinkSync(join(prefix, entry)), new RegExp(`^/opt/target/[01]/${entry}$`));
  }
  assert.match(readFileSync(join(prefix, "bin/lith-intl-datagen.id"), "utf8"), /^id-[01]$/);
  assert.match(readFileSync(join(prefix, "lib/lith/lithalloc.o"), "utf8"), /^object-[01]$/);
  for (const dir of ["bin", "lib", "lib/lith"]) {
    assert.deepEqual(readdirSync(join(prefix, dir)).filter((n) => n.startsWith(".install-")), [], `temporary entries left in ${dir}`);
  }
});

test("publishing keeps an identical link, replaces a different one, a file and a directory in the way", (t) => {
  const prefix = mkdtempSync(join(tmpdir(), "prefix-publish-"));
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const path = join(prefix, "bin/ld.lld");
  publishLink("/opt/a", path);
  const first = lstatSync(path).ino;
  publishLink("/opt/a", path);
  assert.equal(lstatSync(path).ino, first, "an identical link is left as it is");
  publishLink("/opt/b", path);
  assert.equal(readlinkSync(path), "/opt/b");
  rmSync(path);
  writeFileSync(path, "a copied tool");
  publishLink("/opt/c", path);
  assert.equal(readlinkSync(path), "/opt/c");
  const tree = join(prefix, "lib/lith/std");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/a.ts"), "");
  publishLink("/opt/std", tree);
  assert.equal(readlinkSync(tree), "/opt/std");
  publishText(join(prefix, "id"), "x");
  publishText(join(prefix, "id"), "y");
  assert.equal(readFileSync(join(prefix, "id"), "utf8"), "y");
  assert.throws(() => publishBuilt(join(prefix, "o"), () => { throw new Error("build failed"); }), /build failed/);
  assert.deepEqual(readdirSync(prefix).filter((n) => n.startsWith(".install-") || n === "o"), [], "a failed build publishes nothing");
});
