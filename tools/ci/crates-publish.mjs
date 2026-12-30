// Publishes the crates typelith-macros and typelith from main when their content is not what crates.io has.
//
//   node tools/ci/crates-publish.mjs prepare <directory> <version>
//   node tools/ci/crates-publish.mjs upload <directory> <version>
//
// `prepare` packs and compiles both when something changed, and writes `changed=true` or `changed=false` for the next steps. `upload`
// publishes them in the order in which they need each other, with the token in CARGO_REGISTRY_TOKEN. It can be run again: a version that is
// there with the same content is left alone, with another content it is an error.
//
// crates.io trusts the workflow (rust-lang/crates-io-auth-action); the token it gives ends with the job. No code of a dependency runs beside it:
// what is uploaded was compiled by `prepare`.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareVersions } from "../../packages/compiler/src/util/version.ts";
import { CRATES, differences, pack, stage } from "../build/crates.mjs";

const INDEX = "https://index.crates.io", FILES = "https://static.crates.io/crates";

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return response;
}

/** crates.io, and the work on the crates; a test gives its own. */
export const real = {
  crates: CRATES, differences, pack, stage,
  /** The versions of a crate, the withdrawn ones too: none of them can be published again. */
  async versions(name) {
    const text = await (await get(`${INDEX}/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`))?.text();
    return text === undefined ? undefined : text.trim().split("\n").map(line => JSON.parse(line).vers);
  },
  async file(name, version, directory) {
    const path = join(directory, `${name}-${version}.crate`), response = await get(`${FILES}/${name}/${name}-${version}.crate`);
    if (!response) throw Error(`crates.io names ${name} ${version} and does not have its file`);
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    return path;
  },
  publish: (name, directory) => execFileSync("cargo", ["publish", "--no-verify", "--allow-dirty", "--package", name], { cwd: directory, stdio: "inherit" }),
};

const temporary = () => mkdtempDisposableSync(join(tmpdir(), "crates-publish-"));

/** What of the crates is not what crates.io has in its newest version; empty when nothing has to be published. */
export async function changes(io) {
  const newest = new Set();
  for (const name of io.crates) {
    const versions = await io.versions(name);
    if (!versions) throw Error(`crates.io does not know ${name}: a person has to publish a first version and set its trusted publisher`);
    newest.add(versions.sort(compareVersions).at(-1));
  }
  // they need each other in one version; an upload that stopped half way left two
  if (newest.size > 1) return [`their newest versions are ${[...newest].join(" and ")}`];
  const [version] = newest;
  using ours = temporary();
  using theirs = temporary();
  const packed = io.pack(version, ours.path, false), changed = [];
  for (const [i, name] of io.crates.entries()) changed.push(...io.differences(packed[i], await io.file(name, version, theirs.path)).map(file => name + "/" + file));
  return changed;
}

export async function upload(io, directory, version) {
  using sources = temporary();
  using again = temporary();
  using theirs = temporary();
  const tried = name => join(directory, `${name}-${version}.crate`), done = [];
  for (const [i, file] of io.pack(version, again.path, false).entries()) {
    const other = io.differences(file, tried(io.crates[i]));
    if (other.length) throw Error(`${io.crates[i]} is not what was tried: ${other.join(", ")}`);
  }
  io.stage(sources.path, version);
  for (const name of io.crates) {
    if ((await io.versions(name))?.includes(version)) {
      const other = io.differences(tried(name), await io.file(name, version, theirs.path));
      if (other.length) throw Error(`${name} ${version} is at crates.io with another content: ${other.join(", ")}`);
      continue;
    }
    io.publish(name, sources.path);
    done.push(name);
  }
  return done;
}

if (import.meta.main) {
  const say = (line, outputs = {}) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
  };
  const [command, directory, version, ...more] = process.argv.slice(2);
  if (!version || more.length || !["prepare", "upload"].includes(command)) throw Error("usage: node tools/ci/crates-publish.mjs prepare | upload <directory> <version>");
  if (command === "prepare") {
    const changed = await changes(real);
    if (changed.length) {
      mkdirSync(resolve(directory), { recursive: true });
      pack(version, resolve(directory));
      say(`crates.io: ${version} of ${CRATES.join(" and ")}. Changed: ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ` and ${changed.length - 10} more` : ""}.`, { changed: true });
    } else say("crates.io: nothing published, both crates have the content of the newest version.", { changed: false });
  } else {
    const done = await upload(real, resolve(directory), version);
    say(done.length ? `crates.io: published ${done.join(" and ")} ${version}.` : `crates.io: ${version} was there already.`);
  }
}
