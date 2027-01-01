// What a toolchain release of this platform consists of (node tools/lith-native.mjs release). The runtime comes from the prefix, the
// compiler is a stage that was built for the old glibc. The LLVM is not in it: release.json names the files of its publisher (llvm.json).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { MACOS_MINIMUM_FLAG } from "../../packages/compiler/src/util/target.ts";
import { remoteShim } from "../../packages/host-node/src/remote-shim.mjs";
import { archiveBuild, linuxArchive } from "./liblith-cas.mjs";
import { checkMacosMinimum, machineNames, machineTraces, readable, SYSTEM_LIBRARIES } from "./portable.mjs";
import { componentInputs, SHARED } from "./component-inputs.mjs";
import { npmInterface } from "./npm-interface.mjs";
import { packInto } from "./npm-pack.mjs";
import { filesOf, release, REPOSITORY, runtimeOf } from "./release-oci.mjs";
import { shippedCache } from "./shipped-cache.mjs";
import { tar } from "./tar.mjs";

const EXE = process.platform === "win32" ? ".exe" : "";
/** The notices in a release: ours, and that of LLVM for the code of its headers in the remote ORC library. */
const OURS = "share/lith/licenses/typelith.txt", LLVM = "share/lith/licenses/llvm.txt";

/** Fails for a program that needs more than the C library and `own`, the libraries of this toolchain. */
function checkPortable(file, own) {
  if (process.platform === "linux") {
    const text = execFileSync("llvm-readelf", ["--program-headers", "--dynamic", "--version-info", file], { encoding: "utf8", maxBuffer: 1 << 30 });
    const wrong = text.split("\n").filter(line => /interpreter: (?!\/lib(64)?\/ld-linux-)|\((RPATH|RUNPATH)\).*\[(?!\$ORIGIN)/.test(line));
    if (wrong.length) throw Error(`${file} is tied to this machine:\n${wrong.join("\n")}`);
    if (/\(RUNPATH\)/.test(text) && own.some(name => text.includes(`[${name}]`))) throw Error(`${file} takes any ${own.join(" or ")} of LD_LIBRARY_PATH: it needs an RPATH`);
    const system = [...SYSTEM_LIBRARIES, ...own];
    const other = [...text.matchAll(/\(NEEDED\).*\[(.*)\]/g)].map(m => m[1]).filter(name => !system.includes(name));
    if (other.length) throw Error(`${file} needs ${other.join(", ")}, which a small system does not have`);
    const newer = [...text.matchAll(/\bGLIBC_2\.(\d+)/g)].map(m => Number(m[1])).filter(minor => minor > 31);
    if (newer.length) throw Error(`${file} needs glibc 2.${Math.max(...newer)}, and 2.31 is what a release may need`);
  }
  if (process.platform === "darwin") {
    const lines = option => execFileSync("otool", [option, file], { encoding: "utf8" }).split("\n").slice(1).map(line => line.trim());
    // A library stands in its own list. Without a directory its name leads nowhere: that of a macro program is `macro.dylib`
    const name = lines("-D")[0], itself = name && !name.includes("/") ? name + " (" : undefined;
    const wrong = lines("-L").filter(line => line && !(itself && line.startsWith(itself)) && !/^(@rpath|@loader_path|@executable_path|\/usr\/lib|\/System\/Library)\//.test(line));
    if (wrong.length) throw Error(`${file} is tied to this machine:\n${wrong.join("\n")}`);
  }
}


/** The commit that a release is made from. What is not in it cannot be rebuilt by anybody. */
export function releaseCommit(root) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const changed = git("status", "--porcelain");
  if (changed) throw Error("a release is made from a commit, and this checkout has changes:\n" + changed);
  return git("rev-parse", "HEAD");
}

/**
 * Writes the OCI layout `dir` and the offline bundle `dir`.tar: the runtime of this machine and everything a compiler on it needs. `prefix`:
 * the assembled one, with the shards of `version`. `compiler`: the executable to ship. `builtBy`: the generation that built stage 1.
 * `llvm`: a directory with the LLVM of llvm.json and its headers.
 */
export async function releaseToolchain({ root, prefix, compiler, version, builtBy, llvm, dir }) {
  const target = basename(prefix), linux = process.platform === "linux" ? linuxArchive(target, prefix) : undefined, commit = releaseCommit(root);
  const temp = mkdtempSync(join(tmpdir(), "lith-release-"));
  try {
    const files = [];
    // `notices`: the files of the release that hold the licences of this one
    const add = (component, path, from, notices, executable = false) => files.push({ component, path, from, notices, executable });
    const tree = (component, path, from, notices) => { for (const name of filesOf(from)) add(component, path + "/" + name, join(from, name), notices); };

    add("lith", OURS, join(root, "LICENSE"), [OURS]);
    add("lith", "bin/lith" + EXE, compiler, ["bin/lith.licenses.txt"], true);
    add("lith", "bin/lith.licenses.txt", compiler + ".licenses.txt", [OURS]);

    tree("sdk", "lib/lith/std", join(root, "packages/std"), [OURS]);
    tree("sdk", "lib/lith/tsconfig", join(root, "packages/tsconfig"), [OURS]);
    tree("sdk", "lib/lith/android/firmware", join(root, "crates/lapis-host/android"), [OURS]);
    tree("sdk", "lib/lith/compiler/src", join(root, "packages/compiler/src"), [OURS]);
    add("sdk", "lib/lith/compiler/package.json", join(root, "packages/compiler/package.json"), [OURS]);
    tree("sdk", "lib/lith/llvm", join(root, "packages/llvm"), [OURS]);

    // Compiled with the LLVM that release.json names and against its headers. Its files come from their publisher
    const record = JSON.parse(readFileSync(join(import.meta.dirname, "llvm.json"), "utf8")), libraries = readdirSync(join(llvm, "lib"));
    const shim = remoteShim({ LITH_LLVM: join(llvm, "bin") }, join(temp, "shim"),
      [...(linux ? [...linux.ldflags, "-static-libgcc", "-Wl,--disable-new-dtags", "-Wl,-rpath,$ORIGIN"] : process.platform === "darwin" ? [MACOS_MINIMUM_FLAG, "-Wl,-rpath,@loader_path"] : []), `-ffile-prefix-map=${llvm}=/llvm`, `-ffile-prefix-map=${root}=/lith`]);
    add("lith", LLVM, join(root, "LICENSES/LLVM.txt"), [LLVM]);
    add("lith", "lib/" + basename(shim), shim, [OURS, LLVM]);

    const runtime = runtimeOf(prefix, target), catalog = `lib/lith/${target}/licenses.json`;
    // The library has the declarations that tools/gen.mjs writes
    const std = join(root, "packages/std");
    for (const name of ["internal-runtime.d.ts", "lith-modules.d.ts"])
      if (!existsSync(join(std, name))) throw Error(join(std, name) + " is missing: it is generated, and has to be there before the library is copied");
    for (const file of SHARED) add("sdk", file, join(root, file), [OURS]);
    // The catalogues name what they have no text for, and a program's notices are made from them. bin/lith has those of the checker
    for (const file of [join(prefix, catalog), join(root, "out/checker", target, "licenses.json")]) {
      const lacking = JSON.parse(readFileSync(file, "utf8")).packages.filter(p => !p.texts.length).map(p => p.name + " " + p.version);
      if (lacking.length) throw Error(`${file}: no license text for ${lacking.join(", ")} (crates/lith-prebuild/licenses/sources.json)`);
    }
    const checked = list => { for (const { path, from, executable } of list) if (executable || /\.(so|dylib)(\.|$)/.test(basename(path))) checkPortable(from, libraries); };
    checked(files); // before they run
    // In "lith", not in "sdk": it is machine code, and serves this binary alone. The loader of the system never looks for it
    const catalogue = `lib/lith/${target}/manifest.json`, installed = [...files, ...runtime.files, ...[...runtime.shards.values()].flat(), { path: catalogue, from: join(prefix, catalogue) }];
    const packed = join(temp, "packages"), tarballs = new Map(packInto(root, packed, { version, lith: version }).map(({ name, file }) => [name, join(packed, file)]));
    const cache = shippedCache(installed, llvm, join(temp, "cache"), tarballs);
    checked(cache);
    for (const { path, from } of cache) add("lith", path, from, [OURS]);
    const all = [...files, ...[...runtime.files, ...[...runtime.shards.values()].flat()].map(file => ({ ...file, notices: [catalog] }))];
    const paths = new Map(all.map(file => [file.path, file]));
    if (paths.size !== all.length) throw Error("a path is twice in the release");
    for (const file of all) {
      if (!file.notices.length) throw Error("no notice for " + file.path);
      for (const path of file.notices) if (!paths.has(path) || !statSync(paths.get(path).from).size) throw Error(`${file.path}: its notice ${path} is not in the release`);
    }
    const names = machineNames([root, archiveBuild(target, linux).env.CARGO_TARGET_DIR, temp, llvm, ...(process.env.HOME ? [process.env.HOME] : [])]);
    const told = all.flatMap(({ path, from }) => {
      try {
        const bytes = readFileSync(from);
        checkMacosMinimum(path, bytes);
        const found = new Set(readable(path, bytes).flatMap(part => machineTraces(part, names)));
        return found.size ? [`${path}: ${[...found].slice(0, 20).join("  ")}`] : [];
      } catch (error) { throw Error(`${path}: ${error.message}`, { cause: error }); }
    });
    if (told.length) throw Error("the release names this machine:\n" + told.join("\n"));

    mkdirSync(dirname(dir), { recursive: true });
    rmSync(dir, { recursive: true, force: true });
    const checker = { repo: "https://github.com/oxc-project/tsrs", commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(root, "out/tsrs"), encoding: "utf8" }).trim() };
    const components = Object.groupBy(files, file => file.component);
    const index = await release(dir, { version, source: { repo: REPOSITORY, commit }, inputs: componentInputs(root, { lapis: true }), interface: npmInterface(root, prefix, target), builtBy, llvm: record, checker }, components, runtime);
    writeFileSync(dir + ".tar", tar(filesOf(dir).map(name => ({ name, data: readFileSync(join(dir, name)) }))));
    const manifest = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).manifests[0], { config, layers } = JSON.parse(readFileSync(join(dir, "blobs/sha256", manifest.digest.slice(7)), "utf8"));
    for (const { size, annotations } of layers) console.log(`${(size / 1048576).toFixed(1).padStart(8)} MB  ${annotations["dev.typelith.component"]}`);
    console.log(`${target} ${version}: ${all.length} files, manifest ${manifest.size} bytes, release.json ${config.size} bytes, index sha256:${index}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
