// The toolchain of the continuous integration: the published release that a build starts from, and the one that a job hands to the
// jobs that run suites with it.
//
//   node tools/ci/toolchain.mjs fetch <version> <directory>   the whole toolchain; <directory> is then LITH_BOOTSTRAP
//   node tools/ci/toolchain.mjs adopt <directory> [runtime] [lith]
//   node tools/ci/toolchain.mjs pack <file.tar>     what this checkout has built
//   node tools/ci/toolchain.mjs unpack <file.tar>   into another checkout of the same commit
//
// `adopt` puts the named components of that toolchain into the prefix of this checkout, after `lith-native.mjs prefix`, and stamps
// them as built from it. Only for components whose inputs the release records as those of the checkout (build/component-inputs.mjs).
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { RELEASE_FILE, toolchain } from "../../packages/compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../packages/compiler/src/util/target.ts";
import { toolchainIO } from "../../packages/host-node/src/commands/toolchain.mjs";
import { componentInputs } from "../build/component-inputs.mjs";
import { archiveSources, singleArchive, stampShards } from "../build/liblith-cas.mjs";
import { nativeBuildInputs, stampNativeBuild } from "../build/native-stamp.mjs";
import { publishText } from "../build/prefix-publish.mjs";
import { checkoutRelease } from "../build/previous.mjs";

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
    singleArchive(dest); // a release has the shards alone
    const files = readdirSync(dest, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => relative(dest, join(entry.parentPath, entry.name)));
    stampShards(dest, "published", {}, files, archiveSources(ROOT), { lapis: true });
  }
  if (components.includes("lith")) {
    // a published compiler is a release build, and the stamp says so
    const before = nativeBuildInputs(ROOT, prefix, true), binary = join(prefix, "bin/lith.adopted");
    cpSync(join(from, "bin/lith"), binary);
    stampNativeBuild(ROOT, prefix, before, 2, binary); // what a release has
    publishText(join(prefix, RELEASE_FILE), checkoutRelease(ROOT)); // as after a build: this prefix is that of a checkout
  }
}

// written by tools/ci/verdict.mjs for a pull request
const VERDICT = "out/verdict.json";

export function pack(file, root = ROOT) {
  // with what the packages build, which git ignores
  const built = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "packages"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0").filter(path => path && !path.split("/").includes("node_modules"));
  // out/checker/stage1: a test job reads the declarations of the checker from it
  const paths = ["out/toolchain", "out/package-outputs", ...existsSync(join(root, "out/checker/stage1")) ? ["out/checker/stage1"] : [], ...existsSync(join(root, VERDICT)) ? [VERDICT] : [], ...built];
  // the options first: the tar of macOS takes a -T after a file name for another file name
  execFileSync("tar", ["-cf", resolve(file), "--null", "-T", "-"], { cwd: root, input: paths.join("\0"), stdio: ["pipe", "inherit", "inherit"] });
}

function unpack(file) {
  execFileSync("tar", ["-xf", resolve(file)], { cwd: ROOT, stdio: "inherit" });
  // the links of the prefix lead to files of the machine that made it
  execFileSync(process.execPath, ["tools/lith-native.mjs", "prefix"], { cwd: ROOT, stdio: "inherit" });
  if (process.env.GITHUB_ENV && existsSync(join(ROOT, VERDICT))) appendFileSync(process.env.GITHUB_ENV, `LITH_BUILD_VERDICT=${VERDICT}\n`);
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "fetch" && args.length === 2) await fetchRelease(...args);
  else if (command === "adopt" && args.length) adopt(args[0], args.slice(1));
  else if (command === "pack" && args.length === 1) pack(args[0]);
  else if (command === "unpack" && args.length === 1) unpack(args[0]);
  else throw Error("usage: node tools/ci/toolchain.mjs fetch <version> <directory> | adopt <directory> [runtime] [lith] | pack|unpack <file.tar>");
}
