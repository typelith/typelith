// The form of a toolchain release (packages/compiler/src/host/commands/source.ts reads it): an OCI layout whose index has a manifest for each
// platform, whose config is release.json. A layer is a compressed tar with the paths of the prefix: one for each component, and one for each shard
// that not all programs link, which a build fetches when it needs it. The same directory is a static HTTPS source, and as a tar the offline
// bundle.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { NAPI_TABLES } from "../../packages/compiler/src/driver/toolchain/cas/napi-tables.ts";
import { variantKeys } from "../../packages/compiler/src/driver/toolchain/cas/slots.ts";
import { COMPONENTS, LAYER_MEDIA, open, platformOf, RELEASE_MEDIA } from "../../packages/compiler/src/host/commands/source.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { fetchCommit, isCommit } from "./public-commit.mjs";
import { tar } from "./tar.mjs";

export const REPOSITORY = "https://github.com/typelith/typelith", REGISTRY = "https://ghcr.io/v2/typelith/toolchain";
const INDEX = "application/vnd.oci.image.index.v1+json", MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = value => Buffer.from(JSON.stringify(value));
const compressed = (bytes, gzip) => new Promise((done, fail) => {
  new Worker(new URL("./compress-worker.mjs", import.meta.url), { workerData: { bytes, gzip } }).once("message", done).once("error", fail)
    .once("exit", code => fail(Error("the compression of a layer ended with " + code))); // of no effect after a message
});

/** `make` for each of `items`, at most `width` at a time; the results in the order of the items. */
async function sideBySide(items, width, make) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const at = next++;
      results[at] = await make(items[at]);
    }
  }));
  return results;
}

function checked(bytes, { digest, size }) {
  if (digest !== "sha256:" + hash(bytes) || size !== bytes.length) throw Error("digest or length mismatch " + digest);
  return bytes;
}
function descriptor(dir, mediaType, bytes) {
  const sha = hash(bytes);
  writeFileSync(join(dir, "blobs/sha256", sha), bytes);
  return { mediaType, digest: "sha256:" + sha, size: bytes.length };
}

/** The files below `dir` with "/", without tests and installed packages. */
export function filesOf(dir) {
  return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.name !== "node_modules" && entry.name !== "test")
    .flatMap(entry => entry.isDirectory() ? filesOf(join(dir, entry.name)).map(name => entry.name + "/" + name) : entry.name).sort();
}

/** The runtime of `target` in `prefix`: { manifest, files, shards }. `files`: what every program or the selection of its shards needs, which is
 * the component. `shards`: name -> files of each other shard. */
export function runtimeOf(prefix, target) {
  const base = "lib/lith/" + target + "/", file = path => ({ path, from: join(prefix, path) });
  const manifest = JSON.parse(readFileSync(join(prefix, base, "manifest.json"), "utf8"));
  if (manifest.target !== target || manifest.schemaVersion !== 1) throw Error("wrong target manifest");
  const variants = variantKeys(manifest.flavors), [inspected] = manifest.flavors.inspect.add, std = base + "inspect-std";
  if (inspected && !existsSync(join(prefix, std, "internal-system.d.ts"))) throw Error("release without " + std);
  // The manifest itself is in release.json
  const files = [manifest.abiSummaryFile, "licenses.json", "lithalloc.o", ...NAPI_TABLES.map(name => "exports/" + name)].map(path => file(base + path)), shards = new Map();
  for (const [key, shard] of Object.entries(manifest.shards)) {
    const archive = file(base + shard.path);
    checked(readFileSync(archive.from), { digest: "sha256:" + shard.sha256, size: shard.size });
    // The link closure is computed over all symbols, also to name a shard that is not there
    files.push(file(base + shard.symbols));
    // A variant is linked always in its flavor, and only there
    if (shard.always && !variants.has(key)) files.push(archive);
    // Inspected programs are compiled with a standard library of their own. It comes with a shard that all of them link
    else shards.set(key, [...key === inspected ? filesOf(join(prefix, std)).map(name => file(std + "/" + name)) : [], archive]);
  }
  return { manifest, files, shards };
}

const about = version => ({ "org.opencontainers.image.version": version, "org.opencontainers.image.source": REPOSITORY, "org.opencontainers.image.licenses": "MPL-2.0" });

function writeIndex(dir, version, manifests) {
  // The order in which they were made is no part of a release
  const name = m => m.platform.os + "/" + m.platform.architecture;
  const index = json({ schemaVersion: 2, mediaType: INDEX, manifests: manifests.toSorted((a, b) => name(a) < name(b) ? -1 : 1), annotations: about(version) });
  writeFileSync(join(dir, "oci-layout"), json({ imageLayoutVersion: "1.0.0" }));
  writeFileSync(join(dir, "index.json"), index);
  return hash(index);
}

/** Writes the layout `dir` for one target and returns the hash of its index. `facts`: what release.json says besides the layers: version,
 * source, inputs, builtBy, llvm and checker. `components`: name -> files ({ path, from, executable }). `runtime`: from `runtimeOf`. */
export async function release(dir, facts, components, runtime) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(facts.version)) throw Error("invalid version " + facts.version);
  mkdirSync(join(dir, "blobs/sha256"), { recursive: true });
  const { manifest } = runtime, keys = Object.keys(manifest.shards).sort();
  const names = COMPONENTS.filter(name => name === "runtime" || components[name]);
  const wanted = [...names.map(name => ({ title: name, files: name === "runtime" ? runtime.files : components[name], gzip: name === "lith" })),
    ...keys.filter(key => runtime.shards.has(key)).map(key => ({ title: "runtime-" + key, files: runtime.shards.get(key) }))];
  // Compressing is most of the time, one layer on each core. What is in a layer does not depend on that
  const packed = await sideBySide(wanted, availableParallelism(), async ({ title, files, gzip = false }) => {
    const unpacked = tar(files.map(({ path, from, executable }) => ({ name: path, data: readFileSync(from), executable })));
    const bytes = await compressed(unpacked, gzip);
    return { title, gzip, bytes, unpacked: "sha256:" + hash(unpacked) };
  });
  const layers = [], written = new Map(packed.map(({ title, gzip, bytes, unpacked }) => {
    const { mediaType, digest, size } = descriptor(dir, gzip ? LAYER_MEDIA.gzip : LAYER_MEDIA.zstd, bytes);
    layers.push({ mediaType, digest, size, annotations: { "dev.typelith.component": title, "org.opencontainers.image.title": title + (gzip ? ".tar.gz" : ".tar.zst") } });
    return [title, { mediaType, digest, size, unpacked }];
  }));
  const made = names.map(name => ({ name, ...written.get(name) }));
  const shards = Object.fromEntries(keys.map(key => [key, { ...manifest.shards[key], ...(runtime.shards.has(key) ? { layer: written.get("runtime-" + key) } : {}) }]));
  const config = descriptor(dir, RELEASE_MEDIA, Buffer.from(JSON.stringify({ ...facts, components: made, runtime: { ...manifest, shards } }) + "\n"));
  const bytes = json({ schemaVersion: 2, mediaType: MANIFEST, config, layers, annotations: about(facts.version) });
  return writeIndex(dir, facts.version, [{ ...descriptor(dir, MANIFEST, bytes), platform: platformOf(manifest.target) }]);
}

/** One layout of the layouts `dirs`, each of another target: every blob is checked. They have one version and one commit, and the same files in
 * the component `sdk`, which is for all platforms. */
export function joinReleases(dirs, out, version) {
  mkdirSync(join(out, "blobs/sha256"), { recursive: true });
  const manifests = [], platforms = new Set(), commits = new Set(), same = new Map();
  for (const dir of dirs) {
    const copy = d => {
      const file = join("blobs/sha256", d.digest.slice(7)), bytes = checked(readFileSync(join(dir, file)), d);
      writeFileSync(join(out, file), bytes);
      return bytes;
    };
    for (const d of JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).manifests) {
      const platform = d.platform.os + "/" + d.platform.architecture, manifest = JSON.parse(copy(d)), said = JSON.parse(copy(manifest.config));
      if (said.version !== version) throw Error(dir + " is version " + said.version + ", not " + version);
      if (platforms.has(platform)) throw Error("two releases for " + platform);
      platforms.add(platform);
      commits.add(said.source.commit);
      // The compiler that built them is another on each platform, and their files are the same
      for (const { name, digest } of said.components) if (name === "sdk") {
        if ((same.get(name) ?? digest) !== digest) throw Error("the component " + name + " of " + platform + " has other files than that of the other platforms");
        same.set(name, digest);
      }
      manifest.layers.forEach(copy);
      manifests.push(d);
    }
  }
  if (commits.size !== 1) throw Error("releases of several commits: " + [...commits].join(", "));
  return writeIndex(out, version, manifests);
}

// The index of the releases that `lith-native.mjs release` wrote, one for each target. Prints tools/build/bootstrap.json for the checkouts
// whose previous generation it is.
//   node tools/build/release-oci.mjs --join <version> <new directory> <release directory>...
if (import.meta.main && process.argv[2] === "--join") {
  const [version, out, ...dirs] = process.argv.slice(3);
  if (!dirs.length || existsSync(out)) throw Error("usage: node tools/build/release-oci.mjs --join <version> <new directory> <release directory>...");
  const index = joinReleases(dirs, out, version);
  // Whoever has a release has to find its sources
  const manifest = JSON.parse(readFileSync(join(out, "index.json"), "utf8")).manifests[0], file = d => join(out, "blobs/sha256", d.digest.slice(7));
  const { repo, commit } = JSON.parse(readFileSync(file(JSON.parse(readFileSync(file(manifest), "utf8")).config), "utf8")).source;
  using temp = mkdtempDisposableSync(join(tmpdir(), "lith-join-"));
  if (!isCommit(commit) || !fetchCommit(temp.path, repo, commit)) {
    rmSync(out, { recursive: true });
    throw Error(repo + " does not have the commit " + commit + " that this release was made from");
  }
  console.log(JSON.stringify({ registry: REGISTRY, version, digest: "sha256:" + index }, null, 2));
}

// Writes the runtime in the prefix of this checkout as a release and reads it back as the installer does.
if (import.meta.main && process.argv.includes("--check")) {
  const { toolchainIO } = await import("../../packages/host-node/src/commands/toolchain.mjs");
  const target = rustTriple(process.platform, process.arch), prefix = resolve("out/toolchain", target);
  using temp = mkdtempDisposableSync(join(tmpdir(), "release-oci-"));
  const dir = join(temp.path, "layout"), runtime = runtimeOf(prefix, target);
  await release(dir, { version: "check" }, {}, runtime);
  writeFileSync(dir + ".tar", tar(filesOf(dir).map(name => ({ name, data: readFileSync(join(dir, name)) }))));
  const from = open(toolchainIO, undefined, dir + ".tar"), { release: said } = await from.release("check", target);
  const same = async (layer, files) => {
    const members = await from.layer(layer);
    if (members.size !== files.length || !files.every(({ path, from }) => members.has(path) && readFileSync(from).equals(members.get(path).data))) throw Error("release mismatch " + layer.digest);
  };
  await same(said.components[0], runtime.files);
  for (const [key, files] of runtime.shards) await same(said.runtime.shards[key].layer, files);
  console.log("release-oci", target, 1 + runtime.shards.size, "layers verified");
}
