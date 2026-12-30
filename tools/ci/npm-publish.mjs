// Publishes the npm packages from main, as one set, when the content of any of them is not what npm has.
//
//   node tools/ci/npm-publish.mjs prepare <directory> <version> <toolchain>
//   node tools/ci/npm-publish.mjs upload <directory>
//
// `prepare` packs them when something changed, and writes `changed=true` or `changed=false` for the next steps. <toolchain> is the
// release that the packages were built with and that serves this commit. `upload` publishes the tarballs in the order in which they need
// each other. It can be run again: a version that is there with the same content is left alone, with another content it is an error.
//
// npm gets no token: the job has the permission `id-token: write`, and npm trusts this workflow (npm-names.mjs).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, DEFAULT_SOURCE } from "../../packages/compiler/src/host/commands/registry.ts";
import { compareVersions, neededToolchain } from "../../packages/compiler/src/util/version.ts";
import { packAll, sameContent, tarball, unpack } from "../build/npm-pack.mjs";

const ROOT = resolve(import.meta.dirname, "../.."), NPM = (process.env.NPM_CONFIG_REGISTRY ?? "https://registry.npmjs.org").replace(/\/$/, "");
const say = (line, outputs = {}) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
};

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return response;
}
/** What npm says of a package; undefined for one it does not have. */
const packument = async name => await (await get(`${NPM}/${name.replace("/", "%2f")}`))?.json();
/** The files of a published version. */
async function contentOf({ dist }) {
  const bytes = Buffer.from(await (await get(dist.tarball)).arrayBuffer()), [algorithm, wanted] = dist.integrity.split(/-(.*)/s);
  if (createHash(algorithm).update(bytes).digest("base64") !== wanted) throw Error(`${dist.tarball} is not what npm says it is`);
  return unpack(bytes);
}

/** One hash of what the packages use of a toolchain release, over its platforms. */
async function interfaceOf(version) {
  const source = process.env.LITH_REGISTRY ?? DEFAULT_SOURCE.url, registry = client(), json = async path => JSON.parse(Buffer.from(await registry.download(`${source}/${path}`)).toString("utf8"));
  const platforms = [];
  for (const { digest, platform } of (await json(`manifests/${version}`)).manifests) {
    const { interface: used } = await json("blobs/" + (await json(`manifests/${digest}`)).config.digest);
    if (!used) return undefined; // a release from before there was one
    platforms.push(`${platform.os} ${platform.architecture} ${used}`);
  }
  return createHash("sha256").update(platforms.sort().join("\n")).digest("hex").slice(0, 16);
}

async function prepare(directory, version, toolchain) {
  // the bound does not count as content
  const packed = packAll(ROOT, { version, lith: toolchain }), names = new Set(packed.map(p => p.name)), missing = [], changed = [];
  let last;
  for (const { name, files } of packed) {
    const known = await packument(name), latest = known?.versions?.[known["dist-tags"]?.latest];
    if (!known) missing.push(name);
    // what only holds a name was never a toolchain's
    else if (!neededToolchain(latest?.engines)) changed.push(name);
    else {
      last ??= latest;
      if (!sameContent(await contentOf(latest), files, names)) changed.push(name);
    }
  }
  if (missing.length) throw Error(`npm does not know ${missing.join(", ")}: a person has to run tools/ci/npm-names.mjs first`);
  if (!changed.length) return say(`npm: nothing published, all ${packed.length} packages have the content of ${last.version}.`, { changed: false });
  const contract = await interfaceOf(toolchain), bound = contract && last?.lithInterface === contract ? neededToolchain(last.engines) : toolchain;
  mkdirSync(directory, { recursive: true });
  const set = packAll(ROOT, { version, lith: bound, contract }).map(({ name, files }) => {
    const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
    writeFileSync(join(directory, file), tarball(files));
    return { name, version, file };
  });
  writeFileSync(join(directory, "set.json"), JSON.stringify(set, null, 2) + "\n");
  say(`npm: ${version} of ${set.length} packages, for lith ${bound} or newer. Changed: ${changed.join(", ")}.`, { changed: true });
}

async function upload(directory) {
  const set = JSON.parse(readFileSync(join(directory, "set.json"), "utf8")), names = new Set(set.map(p => p.name)), done = [];
  // The run of an older commit, started again after a newer one has published, would make its version `latest`
  for (const { name, version } of set) {
    const latest = (await packument(name))?.["dist-tags"]?.latest;
    if (latest !== undefined && compareVersions(latest, version) > 0) throw Error(`npm has ${name} ${latest}, which is newer than ${version}: run the newest run again, not this one`);
  }
  for (const { name, version, file } of set) {
    const there = (await packument(name))?.versions?.[version], path = join(directory, file);
    if (there) {
      if (!sameContent(await contentOf(there), unpack(readFileSync(path)), names)) throw Error(`${name} ${version} is at npm with another content`);
      console.log(`${name} ${version} is already there`);
      continue;
    }
    // Without a release there is no better version than the newest of main, and npm wants a tag said for such a version
    const { status } = spawnSync("npm", ["publish", path, "--access", "public", "--tag", "latest", "--ignore-scripts"], { stdio: "inherit" });
    if (status !== 0) throw Error(`npm publish of ${name} ended with ${status}. ${done.length} of ${set.length} are published; run this job again to go on`);
    done.push(name);
  }
  say(`npm: published ${done.length} of ${set.length} packages, the others were there.`);
}

const [command, ...args] = process.argv.slice(2);
if (command === "prepare" && args.length === 3) await prepare(resolve(args[0]), args[1], args[2]);
else if (command === "upload" && args.length === 1) await upload(resolve(args[0]));
else throw Error("usage: node tools/ci/npm-publish.mjs prepare <directory> <version> <toolchain> | upload <directory>");
