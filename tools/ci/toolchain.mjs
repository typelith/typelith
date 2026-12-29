// The published release that a build of the continuous integration starts from.
//
//   node tools/ci/toolchain.mjs fetch <version> <directory>   the whole toolchain; <directory> is then LITH_BOOTSTRAP
//   node tools/ci/toolchain.mjs adopt <directory> [runtime] [lith]
//
// `adopt` puts the named components of that toolchain into the prefix of this checkout, after `lith-native.mjs prefix`, and stamps
// them as built from it. Only for components whose inputs the release records as those of the checkout (build/component-inputs.mjs).
import { cpSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { RELEASE_FILE, toolchain } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { toolchainIO } from "../../packages/host-node/src/commands/toolchain.mjs";
import { componentInputs } from "../build/component-inputs.mjs";
import { archiveSources, stampShards } from "../build/liblith-cas.mjs";
import { nativeBuildInputs, stampNativeBuild } from "../build/native-stamp.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const triple = rustTriple(process.platform, process.arch);

async function fetchRelease(version, directory) {
  const home = resolve(directory) + ".home";
  mkdirSync(home, { recursive: true });
  const { prefix } = await toolchain(toolchainIO, { home, cwd: home, triple, env: () => undefined }, ["use", version, "--all", "--llvm-dev"]);
  renameSync(prefix, resolve(directory));
}

function adopt(directory, components) {
  const from = resolve(directory), prefix = join(ROOT, "out/toolchain", triple);
  const had = JSON.parse(readFileSync(join(from, RELEASE_FILE), "utf8")).inputs ?? {}, here = componentInputs(ROOT);
  for (const component of components) if (had[component] !== here[component]) throw Error(`the ${component} of ${from} was made of other sources`);
  if (components.includes("runtime")) {
    const shards = join("lib/lith", triple), dest = join(prefix, shards);
    rmSync(dest, { recursive: true, force: true });
    cpSync(join(from, shards), dest, { recursive: true });
    const files = readdirSync(dest, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => relative(dest, join(entry.parentPath, entry.name)));
    stampShards(dest, "published", {}, files, archiveSources(ROOT));
  }
  if (components.includes("lith")) {
    // a published compiler is a release build, and the stamp says so
    const before = nativeBuildInputs(ROOT, prefix, true), binary = join(prefix, "bin/lith.adopted");
    cpSync(join(from, "bin/lith"), binary);
    stampNativeBuild(ROOT, prefix, before, binary);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "fetch" && args.length === 2) await fetchRelease(...args);
else if (command === "adopt" && args.length) adopt(args[0], args.slice(1));
else throw Error("usage: node tools/ci/toolchain.mjs fetch <version> <directory> | adopt <directory> [runtime] [lith]");
