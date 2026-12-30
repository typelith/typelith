#!/usr/bin/env node
// Which programs a change can alter, told by what the build made of it. `list` describes the build of a checkout, `compare` says
// what differs between two such lists. A list is made on one machine and in one way, or the two say nothing about each other.
//
//   node tools/gates/built.mjs list <list.json>
//   node tools/gates/built.mjs compare <base list.json> <head list.json> [<verdict.json>]
//
// The verdict is {"all": reason} when any program may behave differently, or {"all": null, "keys": […]} with the native modules
// whose implementation differs: only programs that import one of them link what changed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const ROOT = resolve(import.meta.dirname, "../..");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// name the sources and the commit, which differ also where what is made of them does not
const STAMPS = /(?:\.src-sha256|\.stamp\.json|[\\/]release\.json)$/;

/** Regular files below `dir`. A link leads to the sources or to the LLVM, which the rules on paths see. */
function filesBelow(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? filesBelow(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []);
}

/** The files of the built prefix and what the packages built, and the two manifests that say what a shard is. */
export function listBuild(root = ROOT) {
  const toolchains = join(root, "out/toolchain");
  const [triple, ...others] = readdirSync(toolchains);
  if (!triple || others.length) throw Error(`one prefix is expected in ${toolchains}`);
  const prefix = join(toolchains, triple), lib = join(prefix, "lib/lith", triple), files = {};
  const add = (name, bytes) => files[name] = sha256(bytes);
  // the stamps name the sources, which differ also where what is made of them does not
  for (const file of filesBelow(prefix)) if (!STAMPS.test(file)) add(file.slice(prefix.length + 1).split(sep).join("/"), readFileSync(file));
  // the runtime in one file is a link into target/, and not every build makes it
  if (existsSync(join(lib, "liblith.a"))) add("liblith.a", readFileSync(join(lib, "liblith.a")));
  const outputs = join(root, "out/package-outputs");
  for (const file of existsSync(outputs) ? filesBelow(outputs) : []) add("package-outputs/" + file.slice(outputs.length + 1), JSON.parse(readFileSync(file, "utf8")).outputs);
  const read = name => JSON.parse(readFileSync(join(lib, name), "utf8"));
  const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { commit, triple, files, manifest: read("manifest.json"), abi: read("abi-manifest.json") };
}

const SHARD_FIELDS_OF_CONTENT = ["sha256", "size", "symbolsSha256"];
const shardFile = /^lib\/lith\/[^/]+\/shards\/(.+?)(?:\.a|\.symbols\.bin)$/;

export function compareBuilds(base, head) {
  const all = reason => ({ base: base.commit, all: reason, keys: [], packages: [] });
  // what a package built is read by that package and by those that depend on it
  const packages = new Set();
  if (base.triple !== head.triple) return all("the builds are of different platforms");
  const { shards: before, ...was } = base.manifest, { shards: after, ...is } = head.manifest;
  if (!isDeepStrictEqual(was, is)) return all("the runtime manifest differs outside its shards");
  const changed = new Set();
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const shape = shard => shard && Object.fromEntries(Object.entries(shard).filter(([key]) => !SHARD_FIELDS_OF_CONTENT.includes(key)));
    if (!isDeepStrictEqual(shape(before[name]), shape(after[name]))) return all(`the shard ${name} is linked differently`);
    if (!isDeepStrictEqual(before[name], after[name])) changed.add(name);
  }
  // the declarations of a shard's modules
  const entries = list => new Set(list.map(entry => JSON.stringify(entry)));
  const [olds, news] = [entries(base.abi), entries(head.abi)];
  const declared = new Set();
  for (const text of [...olds].filter(e => !news.has(e)).concat([...news].filter(e => !olds.has(e)))) {
    const { shard, m } = JSON.parse(text);
    if (!after[shard] || !m) return all(`an entry of the ABI manifest without a module differs: ${text.slice(0, 120)}`);
    changed.add(shard);
    declared.add(m);
  }
  const explained = new Set(["lib/lith/" + head.triple + "/manifest.json", "lib/lith/" + head.triple + "/abi-manifest.json"]);
  // the runtime in one file holds what the shards hold
  if (changed.size) explained.add("liblith.a");
  for (const path of new Set([...Object.keys(base.files), ...Object.keys(head.files)])) {
    if (base.files[path] === head.files[path] || explained.has(path)) continue;
    const output = /^package-outputs\/(.+)\.json$/.exec(path)?.[1];
    if (output !== undefined) {
      packages.add(output);
      continue;
    }
    const name = shardFile.exec(path)?.[1];
    if (name === undefined || !after[name]) return all(`${path} differs`);
    changed.add(name);
  }
  const keys = new Set(declared);
  for (const name of changed) {
    // a program that links a shard which requires this one links this one too
    const users = new Set([name]);
    for (const user of users) for (const [other, shard] of Object.entries(after)) if (shard.requires.includes(user)) users.add(other);
    for (const user of users) {
      const shard = after[user];
      if (shard.always) return all(`the shard ${user} is part of every program`);
      // a shard that provides no module is linked for symbols, which any program may refer to
      if (user === name && !shard.provides.length) return all(`the shard ${name} provides no module`);
      for (const key of shard.provides) keys.add(key);
    }
  }
  return { base: base.commit, all: null, keys: [...keys].sort(), packages: [...packages].sort() };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2), json = file => JSON.parse(readFileSync(file, "utf8"));
  if (command === "list" && args.length === 1) writeFileSync(args[0], JSON.stringify(listBuild()));
  else if (command === "compare" && (args.length === 2 || args.length === 3)) {
    const verdict = compareBuilds(json(args[0]), json(args[1]));
    if (args[2]) writeFileSync(args[2], JSON.stringify(verdict));
    console.log(verdict.all === null ? `only programs that import these differ: ${verdict.keys.join(" ") || "(none: the builds are the same)"}` : `any program may differ: ${verdict.all}`);
  } else {
    console.error("usage: node tools/gates/built.mjs list <list.json> | compare <base> <head> [<verdict>]");
    process.exit(2);
  }
}
