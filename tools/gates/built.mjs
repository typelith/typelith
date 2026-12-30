#!/usr/bin/env node
// Which programs a change of the runtime can alter, told by what the build made of it. `list` describes the runtime that a checkout
// has built, `compare` says what differs between two such lists. A list is made on one kind of machine and in one way (`listName`), or
// the two say nothing about each other. tools/ci/verdict.mjs brings the lists of a pull request and of its base together.
//
//   node tools/gates/built.mjs list <list.json>
//   node tools/gates/built.mjs compare <base list.json> <head list.json> <base commit> [<verdict.json>]
//
// The verdict is {"all": reason} when any program may behave differently, or {"all": null, "keys": […]} with the native modules
// whose implementation differs: only programs that import one of them link what changed.
//
// Only the shards are compared. A test that links the archive in one piece (liblith_prebuild) gets the default features, and a change
// that shows only there is left out until the daily run.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { componentInputs } from "../build/component-inputs.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const TRIPLE = rustTriple(process.platform, process.arch);

/** What a list looks like. Another number is another name, so that no list of an older form is read. */
const FORM = 1;
// Not the runtime: its stamps, which name sources; its form in one file, a link into target/ that not every build makes; and
// std for inspected programs, a copy of packages/std
const APART = /(?:\.src-sha256|\.stamp\.json)$|^liblith\.a$|^inspect-std\//;

/** The name under which the list of a runtime is kept: what it is made of, for which machine, and in which way. ImageOS: the runner of GitHub. */
export function listName(runtime) {
  return "built-" + sha256(JSON.stringify([FORM, runtime, TRIPLE, process.env.ImageOS ?? "", "lith-native archive"]));
}

/** Regular files below `dir`. A link leads to the sources or to the LLVM, which the rules on paths see. */
function filesBelow(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? filesBelow(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []);
}

/** licenses.json numbers its packages and sets over all shards: of each shard, what the numbers stand for. */
export function licensesOfShards({ shards, sets, packages, texts }) {
  const component = packages.map(({ texts: own, ...rest }) => JSON.stringify([rest, own.map(i => texts[i])]));
  const row = sets.map(set => set.map(i => component[i]).sort());
  return Object.fromEntries(Object.entries(shards).map(([name, members]) => [name, sha256(JSON.stringify(members.map(i => row[i])))]));
}

/** The files of the built runtime, and the manifests that say what a shard is. */
export function listBuild(root = ROOT) {
  const lib = join(root, "out/toolchain", TRIPLE, "lib/lith", TRIPLE), files = {};
  const read = name => JSON.parse(readFileSync(join(lib, name), "utf8"));
  for (const file of filesBelow(lib)) {
    const name = file.slice(lib.length + 1).split(sep).join("/");
    if (!APART.test(name) && name !== "licenses.json") files[name] = sha256(readFileSync(file));
  }
  return { form: FORM, inputs: componentInputs(root).runtime, triple: TRIPLE, files, licenses: licensesOfShards(read("licenses.json")), manifest: read("manifest.json"), abi: read("abi-manifest.json") };
}

const SHARD_FIELDS_OF_CONTENT = ["sha256", "size", "symbolsSha256"];
const shardFile = /^shards\/(.+?)(?:\.a|\.symbols\.bin)$/;

/** `commit`: the base, for which alone the verdict holds. */
export function compareBuilds(base, head, commit) {
  const all = reason => ({ base: commit, all: reason, keys: [], licenses: false });
  if (base.form !== head.form || base.triple !== head.triple) return all("the builds are of different platforms or forms");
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
  // a program carries the licences of the shards it links
  const licensed = [...new Set([...Object.keys(base.licenses), ...Object.keys(head.licenses)])].filter(name => base.licenses[name] !== head.licenses[name]);
  for (const name of licensed) {
    if (!after[name]) return all(`the licences of ${name} differ, which is no shard`);
    changed.add(name);
  }
  for (const path of new Set([...Object.keys(base.files), ...Object.keys(head.files)])) {
    if (base.files[path] === head.files[path] || path === "manifest.json" || path === "abi-manifest.json") continue;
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
  return { base: commit, all: null, keys: [...keys].sort(), licenses: licensed.length > 0 };
}

export const verdictText = verdict => verdict.all === null ? `only programs that import these differ: ${verdict.keys.join(" ") || "(none: the builds are the same)"}` : `any program may differ: ${verdict.all}`;

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2), json = file => JSON.parse(readFileSync(file, "utf8"));
  if (command === "list" && args.length === 1) writeFileSync(args[0], JSON.stringify(listBuild()));
  else if (command === "compare" && (args.length === 3 || args.length === 4)) {
    const verdict = compareBuilds(json(args[0]), json(args[1]), args[2]);
    if (args[3]) writeFileSync(args[3], JSON.stringify(verdict));
    console.log(verdictText(verdict));
  } else {
    console.error("usage: node tools/gates/built.mjs list <list.json> | compare <base> <head> <base commit> [<verdict>]");
    process.exit(2);
  }
}
