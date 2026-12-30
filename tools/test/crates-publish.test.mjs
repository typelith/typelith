// When the crates are published, and what an upload that stopped does the next time
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changes, upload } from "../ci/crates-publish.mjs";

/** crates.io in memory. The content of a .crate is one text, `source` that of the checkout. */
function world(source, published) {
  const io = {
    crates: ["m", "t"], source, published, packs: [], fails: undefined,
    differences: (a, b) => readFileSync(a, "utf8") === readFileSync(b, "utf8") ? [] : ["src/lib.rs"],
    pack: (version, out, verify = true) => { io.packs.push([version, verify]); return io.crates.map(name => { const file = join(out, `${name}-${version}.crate`); writeFileSync(file, io.source); return file; }); },
    stage: dir => writeFileSync(join(dir, "staged"), io.source),
    versions: async name => io.published[name] && Object.keys(io.published[name]),
    file: async (name, version, dir) => { const file = join(dir, `${name}-${version}.crate`); writeFileSync(file, io.published[name][version]); return file; },
    publish: (name, dir) => { if (io.fails === name) throw Error("refused"); io.published[name][io.version] = readFileSync(join(dir, "staged"), "utf8"); },
  };
  return io;
}
const both = versions => ({ m: { ...versions }, t: { ...versions } });

test("nothing is published while the content is that of the newest version", async () => {
  // the newest by its number, not by the order of the index
  const io = world("two", both({ "0.1.0-main.10.gb": "two", "0.0.0": "empty", "0.1.0-main.9.ga": "one" }));
  assert.deepEqual(await changes(io), []);
  assert.deepEqual(io.packs, [["0.1.0-main.10.gb", false]]);
  io.source = "three";
  assert.deepEqual(await changes(io), ["m/src/lib.rs", "t/src/lib.rs"]);
  assert.equal((await changes(world("one", both({ "0.0.0": "empty" })))).length, 2);
  await assert.rejects(changes(world("one", { m: { "0.0.0": "empty" } })), /does not know t: a person/);
});

test("an upload that stopped goes on, and other content is never taken for the same", async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-publish-test-"));
  const io = world("one", both({ "0.0.0": "empty" }));
  io.version = "0.1.0-main.5.ga";
  io.pack(io.version, dir.path);
  io.fails = "t";
  await assert.rejects(upload(io, dir.path, io.version), /refused/);
  assert.deepEqual([Object.keys(io.published.m).length, Object.keys(io.published.t).length], [2, 1]);
  // a later run sees two newest versions, whatever the content
  assert.match((await changes(io))[0], /newest versions are/);
  io.fails = undefined;
  assert.deepEqual(await upload(io, dir.path, io.version), ["t"]);
  assert.deepEqual(await upload(io, dir.path, io.version), []);
  assert.deepEqual(await changes(io), []);

  io.published.m[io.version] = "other";
  await assert.rejects(upload(io, dir.path, io.version), /m 0\.1\.0-main\.5\.ga is at crates\.io with another content/);
  io.source = "changed after the trial";
  await assert.rejects(upload(io, dir.path, io.version), /m is not what was tried/);
});
