// A toolchain release of a few bytes for tests, made by the real writer.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { NAPI_TABLES } from "../../packages/compiler/src/driver/toolchain/cas/napi-tables.ts";
import { encodeSymbolIndex } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { platformOf } from "../../packages/compiler/src/host/commands/source.ts";
import { filesOf, release, runtimeOf } from "../build/release-oci.mjs";
import { tar } from "../build/tar.mjs";

export const EXE = process.platform === "win32" ? ".exe" : "", COMMIT = "0123456789abcdef0123456789abcdef01234567";
const digest = data => createHash("sha256").update(data).digest("hex");
/** What each shard can do and the modules it provides, as tools/build/liblith-cas.mjs makes them. Every program links `runtime`. */
const SHARDS = {
  runtime: { features: ["ffi", "hot"], provides: ["lith:ffi", "lith:native:db_sqlite", "lith:native:image"] },
  "runtime-quickjs": { features: [], provides: ["lith:native:quickjs"], requires: ["runtime"] },
  "runtime-lapis": { features: [], provides: ["lith:native:lapis", "lith:native:camera", "lith:native:barcode"], requires: ["runtime"] },
};
const ALWAYS = ["runtime"];

/** Writes the prefix `dir`/prefix with the runtime of `target`, and the layout `dir`/oci of the release `version`. Returns the hash of its
 * index. `lith`: what bin/lith holds; `source`: that of release.json. */
export async function smallRelease(dir, target, { version = "1.2.3", lith = "example host", source = { repo: "https://example.invalid", commit: COMMIT }, out = join(dir, "oci"), host = true, std = "old", llvm = { version: "1", files: [] } } = {}) {
  const prefix = join(dir, "prefix-" + target), base = "lib/lith/" + target + "/";
  const put = (path, data) => { mkdirSync(dirname(join(prefix, path)), { recursive: true }); writeFileSync(join(prefix, path), data); return { path, from: join(prefix, path) }; };
  const symbols = encodeSymbolIndex([]), shards = {};
  for (const [key, { provides, requires = [] }] of Object.entries(SHARDS)) {
    const path = "shards/" + key + ".a", table = "shards/" + key + ".symbols.bin";
    put(base + path, key);
    put(base + table, symbols);
    shards[key] = { path, symbols: table, sha256: digest(key), size: key.length, symbolsSha256: digest(symbols), always: ALWAYS.includes(key), requires, provides };
  }
  put(base + "manifest.json", JSON.stringify({ schemaVersion: 1, lithVersion: version, target, abiSummaryFile: "abi-manifest.json", shards }));
  put(base + "abi-manifest.json", JSON.stringify(Object.entries(SHARDS).flatMap(([shard, { features }]) => features.map(name => ({ k: "feature", name, shard })))));
  put(base + "licenses.json", "{}");
  put(base + "lithalloc.o", "allocator");
  for (const name of NAPI_TABLES) put(base + "exports/" + name, "table");
  const components = !host ? {} : {
    lith: [{ ...put("bin/lith" + EXE, lith), executable: true }, put("bin/README", "not a program")],
    sdk: [put("lib/lith/std/a.ts", std), put("lib/lith/llvm/index.ts", "old")],
  };
  return release(out, { version, source, builtBy: "a test", llvm, checker: {} }, components, runtimeOf(prefix, target));
}

/** The layout `dir` as an offline bundle. */
export const bundleOf = dir => tar(filesOf(dir).map(name => ({ name, data: readFileSync(join(dir, name)) })));

/** A .conda file with `files` (path -> [text, executable]): a zip of stored members, of which one has the files. */
function conda(files) {
  const data = zstdCompressSync(tar(Object.entries(files).map(([name, [text, executable]]) => ({ name, data: Buffer.from(text), executable })))), name = Buffer.from("pkg-small.tar.zst");
  const local = Buffer.alloc(30), entry = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, entry, name, end]);
}

/** Writes the packages of a small LLVM into the directory `dir`, and returns the list that names them below `url`. */
export function smallLlvm(dir, url, target) {
  mkdirSync(dir, { recursive: true });
  const { os, architecture } = platformOf(target);
  return { version: "1", files: [["llvm", ["bin/clang"]], ["llvm-dev", ["bin/llvm-ar", "include/llvm/ar.h"]]].map(([group, paths]) => {
    const data = conda(Object.fromEntries(paths.map(path => [path, [group, true]]))), name = group + ".conda";
    writeFileSync(join(dir, name), data);
    return { platform: os + "/" + architecture, url: url + "/" + name, sha256: digest(data), size: data.length, group, take: Object.fromEntries(paths.map(path => [path, path])) };
  }) };
}
