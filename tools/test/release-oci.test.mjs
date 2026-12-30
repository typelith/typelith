// What is uploaded: one index of several targets, with a layer for each component and each optional shard.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { open } from "../../packages/compiler/src/host/commands/source.ts";
import { toolchainIO } from "../../packages/host-node/src/commands/toolchain.mjs";
import { joinReleases } from "../build/release-oci.mjs";
import { bundleOf, COMMIT, smallRelease } from "../lib/small-release.mjs";

const targets = ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu", "aarch64-apple-darwin"];

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "release-oci-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const layout = async (dir, target, options = {}) => {
  const out = join(dir, "oci-" + target);
  await smallRelease(dir, target, { out, lith: target, ...options });
  return out;
};
// one after the other: they are made in one directory
const layoutsOf = async (dir, of = targets) => {
  const made = [];
  for (const target of of) made.push(await layout(dir, target));
  return made;
};
const json = file => JSON.parse(readFileSync(file, "utf8"));
const blob = (dir, d) => json(join(dir, "blobs/sha256", d.digest.slice(7)));

test("three layouts become one index, which a client of each target reads", async t => {
  const dir = scratch(t), layouts = await layoutsOf(dir), out = join(dir, "all");
  const digest = joinReleases(layouts, out, "1.2.3"), raw = readFileSync(join(out, "index.json")), index = JSON.parse(raw);
  assert.equal(createHash("sha256").update(raw).digest("hex"), digest);
  assert.deepEqual(index.manifests.map(m => m.platform), [{ os: "darwin", architecture: "arm64" }, { os: "linux", architecture: "amd64" }, { os: "linux", architecture: "arm64" }]);
  const about = { "org.opencontainers.image.version": "1.2.3", "org.opencontainers.image.source": "https://github.com/typelith/typelith", "org.opencontainers.image.licenses": "MPL-2.0" };
  assert.deepEqual([index.annotations, blob(out, index.manifests[0]).annotations], [about, about]);
  // Whatever order they are given in
  assert.equal(joinReleases(layouts.toReversed(), join(dir, "again"), "1.2.3"), digest);
  const bundle = join(dir, "bundle.tar");
  writeFileSync(bundle, bundleOf(out));
  for (const target of targets) {
    const from = open(toolchainIO, undefined, bundle), { release } = await from.release("1.2.3", target);
    assert.deepEqual([release.version, release.source.commit], ["1.2.3", COMMIT]);
    assert.deepEqual(release.components.map(c => c.name), ["lith", "sdk", "runtime"]);
    const read = async layer => new Map([...await from.layer(layer)].map(([path, m]) => [path, [Buffer.from(m.data).toString(), m.executable]]));
    const [lith, , runtime] = release.components, { shards } = release.runtime;
    assert.deepEqual([...await read(lith)], [["bin/README", ["not a program", false]], [process.platform === "win32" ? "bin/lith.exe" : "bin/lith", [target, true]]]);
    const base = "lib/lith/" + target + "/";
    // What every program links is no layer of its own; the manifest that names all is in release.json alone
    assert.deepEqual(Object.keys(shards).filter(key => shards[key].layer), ["core-inspect", "dev-inspect"]);
    const always = [...(await read(runtime)).keys()];
    assert.deepEqual(always.filter(path => path.endsWith(".a")), ["core", "vendor"].map(name => base + "shards/" + name + ".a"));
    assert.equal(always.includes(base + "manifest.json"), false);
    assert.deepEqual([...await read(shards["core-inspect"].layer)], [[base + "shards/core-inspect.a", ["core-inspect", false]]]);
    // The library of inspected programs comes with their shard
    assert.deepEqual([...(await read(shards["dev-inspect"].layer)).keys()], ["inspect-std/internal-system.d.ts", "inspect-std/src/lith/fs.ts", "shards/dev-inspect.a"].map(name => base + name));
  }
});

test("a layer says what it is, and what is the same for all targets is there once", async t => {
  const dir = scratch(t), [a, b] = (await layoutsOf(dir)).map(out => blob(out, json(join(out, "index.json")).manifests[0]));
  assert.deepEqual(a.layers.map(l => l.annotations["dev.typelith.component"]), ["lith", "sdk", "runtime", "runtime-core-inspect", "runtime-dev-inspect"]);
  // install.sh unpacks the first one with tar alone
  assert.deepEqual(a.layers.slice(0, 2).map(l => [l.annotations["org.opencontainers.image.title"], l.mediaType.split("+")[1]]), [["lith.tar.gz", "gzip"], ["sdk.tar.zst", "zstd"]]);
  assert.equal(a.layers[1].digest, b.layers[1].digest);
});

test("a joined index has each platform once, one version of one commit, and only blobs that are what they say", async t => {
  const dir = scratch(t), [one, two, three] = targets, first = await layout(dir, one);
  assert.throws(() => joinReleases([first, first], join(dir, "twice"), "1.2.3"), /two releases for linux\/amd64/);
  const later = await layout(dir, two, { version: "1.2.4" });
  assert.throws(() => joinReleases([first, later], join(dir, "mixed"), "1.2.3"), /is version 1\.2\.4, not 1\.2\.3/);
  const other = { repo: "https://example.invalid", commit: "f".repeat(40) };
  const elsewhere = await layout(dir, three, { source: other });
  assert.throws(() => joinReleases([first, elsewhere], join(dir, "commits"), "1.2.3"), /several commits/);
  const changed = await layout(dir, two, { std: "other" });
  assert.throws(() => joinReleases([first, changed], join(dir, "std"), "1.2.3"), /component sdk of linux\/arm64 has other files/);
  const layer = blob(first, json(join(first, "index.json")).manifests[0]).layers[0].digest.slice(7);
  writeFileSync(join(first, "blobs/sha256", layer), "other");
  assert.throws(() => joinReleases([first], join(dir, "changed"), "1.2.3"), /digest or length mismatch/);
});

test("a config that is no release.json for the target, or names another tar, is refused", async t => {
  const dir = scratch(t), out = await layout(dir, targets[0]), bundle = join(dir, "bundle.tar");
  const put = value => { const data = Buffer.from(JSON.stringify(value)), sha = createHash("sha256").update(data).digest("hex"); writeFileSync(join(out, "blobs/sha256", sha), data); return { digest: "sha256:" + sha, size: data.length }; };
  const index = json(join(out, "index.json")), manifest = blob(out, index.manifests[0]), said = blob(out, manifest.config);
  const read = (release, config = {}) => {
    const made = put({ ...manifest, config: { ...manifest.config, ...put(release), ...config } });
    writeFileSync(join(out, "index.json"), JSON.stringify({ ...index, manifests: [{ ...index.manifests[0], ...made }] }));
    writeFileSync(bundle, bundleOf(out));
    return open(toolchainIO, undefined, bundle).release("1.2.3", targets[0]);
  };
  await assert.rejects(read(said, { mediaType: "application/other" }), /Unsupported toolchain release application\/other/);
  await assert.rejects(read({ ...said, runtime: { ...said.runtime, target: targets[1] } }), /is for aarch64-unknown-linux-gnu, not x86_64/);
  const { release } = await read({ ...said, components: said.components.map(c => ({ ...c, unpacked: "sha256:" + "0".repeat(64) })) });
  await assert.rejects(open(toolchainIO, undefined, bundle).layer(release.components[0]), /digest mismatch of the unpacked/);
  await assert.rejects(open(toolchainIO, undefined, bundle).release("1.2.3", targets[1]), /No toolchain 1\.2\.3 for aarch64-unknown-linux-gnu/);
});
