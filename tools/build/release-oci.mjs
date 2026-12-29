// Distribution boundary. No compiler module imports this file. Each layer is
// one zstd-compressed regular file, addressed independently even for host tools.
import { FILE_MEDIA, NAPI_TABLES, layerFile, verifyContent } from "../../packages/compiler/src/driver/toolchain/cas/layers.ts";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { tar } from "./tar.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = value => Buffer.from(JSON.stringify(value));
const indexType = "application/vnd.oci.image.index.v1+json";
const manifestType = "application/vnd.oci.image.manifest.v1+json";

function component(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._+-]*$/.test(value)) throw Error("invalid path component");
  return value;
}
function relative(path) {
  return path.split("/").map(component).join("/");
}
function digest(id) {
  if (!/^sha256:[0-9a-f]{64}$/.test(id)) throw Error("invalid sha256 digest");
  return id.slice(7);
}
function checked(bytes, id, size) {
  verifyContent(id, size, hash(bytes), bytes.length);
  return bytes;
}
function descriptor(dir, mediaType, bytes) {
  const sha = hash(bytes);
  writeFileSync(join(dir, "blobs/sha256", sha), bytes);
  return { mediaType, digest: "sha256:" + sha, size: bytes.length };
}

/** One ustar of the regular files below `dir`. */
function tarOf(dir) {
  return tar(readdirSync(dir, { recursive: true }).map(name => name.split(sep).join("/")).flatMap(name => {
    const stat = lstatSync(join(dir, name));
    if (stat.isDirectory()) return [];
    if (!stat.isFile()) throw Error("cannot release " + name);
    return [{ name, data: readFileSync(join(dir, name)) }];
  }));
}

/** A release file's bytes: `<directory>.tar` of the inspected standard library is made here, everything else is on disk. */
function contentOf(prefix, { path, role }) {
  const file = join(prefix, relative(path));
  return role === "target-inspect-std" ? tarOf(file.replace(/\.tar$/, "")) : readFileSync(file);
}

export function targetFiles(prefix, target) {
  const dir = "lib/lith/" + component(target) + "/";
  const manifest = JSON.parse(readFileSync(join(prefix, dir, "manifest.json")));
  if (manifest.target !== target || manifest.schemaVersion !== 1) throw Error("wrong target manifest");
  const files = ["manifest.json", manifest.abiSummaryFile].map(path => ({ path: dir + relative(path), role: "target-manifest" }));
  if (existsSync(join(prefix, dir, "licenses.json"))) files.push({ path: dir + "licenses.json", role: "target-manifest" });
  if (existsSync(join(prefix, dir, "lithalloc.o"))) files.push({ path: dir + "lithalloc.o", role: "target-allocator" });
  for (const name of NAPI_TABLES) files.push({ path: dir + "exports/" + name, role: "target-manifest" });
  for (const [shard, d] of Object.entries(manifest.shards)) {
    files.push({ role: "target-shard", shard, path: dir + relative(d.path), sha256: d.sha256, size: d.size });
    // Every symbol table ships with the manifest: the link closure resolves over all of them, also to name an absent shard.
    files.push({ role: "target-manifest", path: dir + relative(d.symbols) });
  }
  // Inspected programs are compiled with a standard library of their own, which belongs to the inspected shards
  if (manifest.flavors?.inspect?.add.length) {
    if (!existsSync(join(prefix, dir, "inspect-std/internal-system.d.ts"))) throw Error("release without " + dir + "inspect-std");
    files.push({ path: dir + "inspect-std.tar", role: "target-inspect-std" });
  }
  return files;
}

// One index for all hosts and cross targets. The same directory is a static
// HTTPS source, an OCI layout and the root of the offline tar.zst.
export function release(dir, version, builds) {
  mkdirSync(join(dir, "blobs/sha256"), { recursive: true });
  const config = descriptor(dir, "application/vnd.oci.empty.v1+json", json({}));
  const manifests = [];
  for (const { target, platform, prefix, files = targetFiles(prefix, target) } of builds) {
    // `lith toolchain use` installs the launcher from the version it activates
    for (const { path } of files) {
      const launcher = path.replace(/^bin\/lith(\.exe)?$/, "bin/lith-dispatch$1");
      if (launcher !== path && !files.some(file => file.path === launcher)) throw Error("release without " + launcher);
    }
    const layers = files.map(({ path, role, shard, executable, sha256, size }) => {
      const raw = contentOf(prefix, { path, role });
      if (sha256) checked(raw, "sha256:" + sha256, size);
      const compressed = zstdCompressSync(raw, { params: { [constants.ZSTD_c_compressionLevel]: 19 } });
      return { ...descriptor(dir, FILE_MEDIA, compressed), annotations: {
        "dev.lith.role": role, "dev.lith.target": target, "dev.lith.shard": shard,
        "dev.lith.unpacked.sha256": hash(raw), "dev.lith.unpacked.size": String(raw.length),
        "dev.lith.path": path, "dev.lith.executable": executable ? "1" : "0",
      } };
    });
    const bytes = json({ schemaVersion: 2, mediaType: manifestType, config, layers });
    manifests.push({ ...descriptor(dir, manifestType, bytes), platform, annotations: { "dev.lith.target": target } });
  }
  const index = json({ schemaVersion: 2, mediaType: indexType, manifests,
    annotations: { "org.opencontainers.image.version": component(version) } });
  writeFileSync(join(dir, "oci-layout"), json({ imageLayoutVersion: "1.0.0" }));
  writeFileSync(join(dir, "index.json"), index);
  return hash(index);
}

// Validate the actual assembled target offline, including each compressed and unpacked digest.
if (import.meta.main && process.argv.includes("--check")) {
  const { tmpdir } = await import("node:os");
  const { rustTriple } = await import("../../packages/compiler/src/driver/project/prefix.ts");
  const target = rustTriple(process.platform, process.arch);
  const prefix = resolve("out/toolchain", target);
  const dir = mkdtempSync(join(tmpdir(), "release-oci-"));
  try {
    const index = release(dir, "check", [{ prefix, target }]);
    const blob = d => checked(readFileSync(join(dir, "blobs/sha256", digest(d.digest))), d.digest, d.size);
    const raw = readFileSync(join(dir, "index.json"));
    if (hash(raw) !== index) throw Error("index digest mismatch");
    const manifest = JSON.parse(blob(JSON.parse(raw).manifests[0]));
    blob(manifest.config);
    for (const layer of manifest.layers) {
      const file = layerFile(layer.mediaType, layer.annotations);
      const bytes = zstdDecompressSync(blob(layer));
      checked(bytes, "sha256:" + file.sha256, file.size);
      if (!bytes.equals(contentOf(prefix, { path: file.path, role: layer.annotations["dev.lith.role"] }))) throw Error("release mismatch " + file.path);
    }
    console.log("release-oci", target, manifest.layers.length, "layers verified");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
