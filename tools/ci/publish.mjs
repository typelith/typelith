// Publishes to a registry from main: the packages of npm, or the crates of crates.io. The rules are the same for both:
//   - what belongs together is published together, in one version;
//   - only when the content of one of them is not what the registry has. The checkout is packed as the published version for that, so
//     every byte counts and the number does not;
//   - what is uploaded is what was packed and tried before;
//   - an upload that stopped goes on when it is run again: a version that is there is left alone, and is an error with another content;
//   - a registry can take minutes to show what it took. A package is uploaded as soon as what it needs is there to be installed, and an
//     upload is done when all of it is. After a failure nothing more is uploaded, and what is on its way is waited for;
//   - an older run that is started again publishes nothing after a newer one.
//
//   node tools/ci/publish.mjs prepare npm|crates <directory> <version> <toolchain>
//   node tools/ci/publish.mjs upload npm|crates <directory>
//
// `prepare` packs into the directory when something changed, and writes `changed=true` or `changed=false` for the next steps. <toolchain>
// is the release that serves this commit. `upload` needs the login of the registry (.github/workflows/main.yml).
//
// A registry (registries/) is:
//   title, names            what it is called, and what is published there, each after what it needs
//   unknown                 what a person has to do for a name that it does not have
//   versions(name)          { newest, all }, or undefined for such a name
//   published(name, v)      the files of a version: a map path -> bytes
//   pack(directory, v, { last, toolchain })   writes the packages and set.json, [{ name, version, file }]. `last`: the files of the first
//                           package in its newest version. Without a toolchain it is only to be compared with that
//   read(path)              the files of a packed one
//   needs(path)             the names that a packed one needs in its own version; none where `publish` waits for that itself
//   uploader(directory, set)   { publish({ name, version, file }) }, disposable. `taken` of an error says that the registry may have this
//                           version already and not show it yet
import { appendFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compareVersions } from "../../packages/compiler/src/util/version.ts";
import { crates } from "./registries/crates.mjs";
import { npm } from "./registries/npm.mjs";

const REGISTRIES = { npm, crates };
/** How long a registry may take to show what it took, and how often it is asked. npm has taken five minutes for a package. */
export const PATIENCE = { limit: 10 * 60_000, every: 10_000 };

/** The names of the files that are not the same. */
export const differences = (a, b) => [...new Set([...a.keys(), ...b.keys()])].sort().filter(path => !a.has(path) || !b.get(path)?.equals(a.get(path)));

async function versionsOf(registry, names) {
  const known = new Map();
  for (const name of names) known.set(name, await registry.versions(name));
  const missing = names.filter(name => !known.get(name));
  if (missing.length) throw Error(`${registry.title} does not know ${missing.join(", ")}: ${registry.unknown}`);
  return known;
}

/** Packs what has to be published. Returns why, as a list; an empty one when nothing is new. */
export async function prepare(registry, directory, version, toolchain) {
  const known = await versionsOf(registry, registry.names), newest = [...new Set([...known.values()].map(v => v.newest))];
  // All of it before the packing, which holds this process so long that a connection does not outlive it
  const theirs = new Map(), changed = [];
  for (const name of registry.names) theirs.set(name, await registry.published(name, known.get(name).newest));
  const last = theirs.get(registry.names[0]);
  // An upload that stopped half way left two, which do not fit each other
  if (newest.length > 1) changed.push(`their newest versions are ${newest.join(" and ")}`);
  else {
    using ours = mkdtempDisposableSync(join(tmpdir(), "publish-"));
    for (const { name, file } of await registry.pack(ours.path, newest[0], { last }))
      changed.push(...differences(registry.read(join(ours.path, file)), theirs.get(name)).map(path => `${name}/${path}`));
  }
  if (changed.length) await registry.pack(directory, version, { last, toolchain });
  return changed;
}

/** Publishes what `prepare` has packed. Returns the names that were not there yet. */
export async function upload(registry, directory, patience = PATIENCE) {
  const set = JSON.parse(readFileSync(join(directory, "set.json"), "utf8")), known = await versionsOf(registry, set.map(p => p.name)), done = [];
  for (const { name, version } of set) {
    const { newest } = known.get(name);
    if (compareVersions(newest, version) > 0) throw Error(`${registry.title} has ${name} ${newest}, which is newer than ${version}: run the newest run again, not this one`);
  }
  const there = set.filter(({ name, version }) => known.get(name).all.includes(version)), missing = set.filter(one => !there.includes(one));
  const same = async ({ name, version, file }) => {
    const other = differences(registry.read(join(directory, file)), await registry.published(name, version));
    if (other.length) throw Error(`${name} ${version} is at ${registry.title} with another content: ${other.join(", ")}`);
  };
  for (const one of there) await same(one);
  if (!missing.length) return done;
  using uploader = await registry.uploader(directory, set);
  // Two that need each other have an order all the same, and only the second can wait
  const needs = new Map(missing.map((one, i) => { const names = registry.needs(join(directory, one.file)); return [one, missing.slice(0, i).filter(({ name }) => names.includes(name))]; }));
  // One upload at a time, and as many at once as there are that wait to be shown: `sent` has until when, and why the registry refused it
  const waiting = new Set(missing), sent = new Map(), shown = [];
  let failure;
  const fail = (what, cause) => { failure ??= { what, cause }; };
  while (sent.size || (waiting.size && !failure)) {
    for (const [one, { until, refused }] of sent) {
      let known, unanswered;
      try { known = await registry.versions(one.name); } catch (error) { unanswered = error; } // the next time it may answer
      if (known?.all.includes(one.version)) {
        sent.delete(one);
        try {
          if (refused) await same(one);
          shown.push(one);
        } catch (error) { fail(error.message, error.cause); }
      } else if (performance.now() >= until) {
        sent.delete(one);
        waiting.add(one);
        if (refused) fail(`${registry.title} did not take ${one.name}`, refused);
        else fail(`${registry.title} does not show ${one.name} ${one.version} after ${Math.round(patience.limit / 60_000)} minutes`, unanswered);
      }
    }
    const next = failure ? undefined : [...waiting].find(one => needs.get(one).every(other => shown.includes(other)));
    if (!next) {
      if (sent.size) await sleep(patience.every);
      continue;
    }
    waiting.delete(next);
    let refused;
    try {
      uploader.publish(next);
      done.push(next.name);
    } catch (error) { refused = error; }
    // An upload before this run can have been taken and not be shown yet
    sent.set(next, { until: performance.now() + (refused && !refused.taken ? 0 : patience.limit), refused });
  }
  if (!failure) return done;
  const list = of => of.map(({ name }) => name).join(", ") || "none";
  throw Error(`${failure.what}. ${done.length} of ${set.length} were published now; run this job again to go on. Can be installed: ${list([...there, ...shown])}. Uploaded and not shown: ${list([...waiting].filter(({ name }) => done.includes(name)))}. Not uploaded: ${list([...waiting].filter(({ name }) => !done.includes(name)))}`, { cause: failure.cause });
}

if (import.meta.main) {
  const [command, which, directory, ...more] = process.argv.slice(2), registry = Object.hasOwn(REGISTRIES, which) ? REGISTRIES[which]() : undefined;
  const say = (line, outputs = {}) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
  };
  if (registry && command === "prepare" && more.length === 2) {
    const changed = await prepare(registry, resolve(directory), ...more), all = registry.names.length;
    if (changed.length) say(`${registry.title}: ${more[0]} of ${all} packages. Changed: ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ` and ${changed.length - 10} more` : ""}.`, { changed: true });
    else say(`${registry.title}: nothing published, all ${all} packages have the content of the newest version.`, { changed: false });
  } else if (registry && command === "upload" && directory && !more.length) {
    const done = await upload(registry, resolve(directory)), all = registry.names.length;
    say(`${registry.title}: published ${done.length} of ${all} packages${done.length < all ? ", the others were there" : ""}. All can be installed.`);
  } else throw Error("usage: node tools/ci/publish.mjs prepare npm|crates <directory> <version> <toolchain> | upload npm|crates <directory>");
}
