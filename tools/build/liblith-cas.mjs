// Run from the repository root: node tools/build/liblith-cas.mjs <rust-triple> <prefix> [version]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, extname, sep } from "node:path";
import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { alive } from "../../packages/host-node/src/lith/process.mjs";
import { NAPI_TABLES } from "../../packages/compiler/src/driver/toolchain/cas/napi-tables.ts";
import { linuxClang, linuxGnu, linuxSysroot, targetDescription } from "../../packages/compiler/src/driver/toolchain/toolchain.ts";
import { darwinTarget } from "../../packages/compiler/src/driver/packaging/mobile.ts";
import { carriedLicenses, licenseCatalog, licenseInputs, memberPackages, STD } from "./licenses.mjs";
import { contentHash, sourceFiles } from "./native-stamp.mjs";
import { archiveIndex, archiveMembers, archiveStampPath, decodeSymbolIndex, encodeSymbolIndex, memberManifest, objectSection, objectSymbols, SHARDS_STAMP as stampName } from "../../packages/compiler/src/driver/toolchain/archive.ts";

// Providers enter the archive only when linked into the superset.
const microShards = {
  av: "lapis-av",
  barcode: "lith-barcode",
  camera: "lapis-camera",
  image: "lith-image",
  loro: "lith-loro",
  http23: "lith-http23-base",
};

export function standardSlots(platform, extensions = {}) {
  const host = "lapis-" + platform;
  const optional = (provides, requires = ["core"]) => ({ always: false, provides, requires });
  const slots = {
    vendor: { always: true, requires: [], provides: [] },
    core: { always: true, requires: ["vendor"], provides: [
      "lith:internal:core", "lith:internal:runtime", "lith:internal:system", "lith:ffi",
    ] },
    // Linked when a selected object needs one of its symbols (the driver's link closure, prefix.ts linkShards).
    intl: optional([]),
    // Same module as the byte-stream handles. Only its two QUIC entry symbols pull in this shard.
    "http23-h3": optional([], ["http23"]),
    sqlite: optional(["lith:native:db_sqlite"]),
    postgres: optional(["lith:native:db_postgres"]),
    mysql: optional(["lith:native:db_mysql"]),
    "lapis-core": optional(["lith:native:lapis"], ["core", host]),
    [host]: optional([], ["linux", "android", "windows"].includes(platform) ? ["core", "lapis-text"] : ["core"]),
  };
  if (slots[host].requires.includes("lapis-text")) slots["lapis-text"] = optional([]);
  for (const key of Object.keys(microShards)) slots[key] = optional(["lith:native:" + key.replaceAll("-", "_")]);
  for (const key of Object.keys(extensions)) {
    const slot = extensions[key];
    if (!/^[a-z][a-z0-9-]*$/.test(key) || key in slots || /-inspect$/.test(key)) throw Error("invalid slot " + key);
    slots[key] = slot;
  }
  return slots;
}

export function replacements(plain, variant) {
  const result = {};
  for (const key of Object.keys(plain)) {
    if (!variant[key]) throw Error("missing inspect slot " + key);
    if (variant[key] !== plain[key]) result[key] = key + "-inspect";
  }
  for (const key of Object.keys(variant)) {
    if (key !== "dev-inspect" && !plain[key]) throw Error("missing plain slot " + key);
  }
  if (!variant["dev-inspect"] || plain["dev-inspect"]) throw Error("invalid inspector slot");
  return result;
}

const hash = data => createHash("sha256").update(data).digest("hex");
export const fileHash = file => hash(readFileSync(file));

const packer = ["toolchain/archive.ts", "packaging/mobile.ts", "toolchain/toolchain.ts", "toolchain/cas/napi-tables.ts", "toolchain/cas/slots.ts", "../util/licenses.ts"].map(file => "packages/compiler/src/driver/" + file);
/** The part of the native compiler that is no part of the runtime (tools/build/checker-archive.mjs). */
export const CHECKER_CRATE = "crates/lith-checker";
/** What `archiveSources` hashes; `others`: see `sourceFiles`. */
export const archiveSourceFiles = (root, others) => sourceFiles(root, ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "tools/build/liblith-cas.mjs", "tools/build/licenses.mjs", ...packer], ["crates", ".cargo"], others, [CHECKER_CRATE]);
/** Everything of the checkout `root` that decides the bytes of its archives: the crates, how they are built, and this packer. */
export function archiveSources(root) {
  return contentHash(root, archiveSourceFiles(root));
}
const run = (cmd, args, env = process.env, cwd = undefined) => execFileSync(cmd, args, {
  env, cwd, encoding: "utf8", maxBuffer: 128 << 20, stdio: ["ignore", "pipe", "inherit"],
}).trim();

export function linuxArchive(target, prefix) {
  const host = { env: key => process.env[key], exists: existsSync, join, readFile: readFileSync };
  const root = linuxSysroot(host, target, join(prefix, "lib/lith", target));
  const clang = linuxClang(host, prefix);
  // Nix separates clang's builtin headers from its executable. Ask the wrapper for their location.
  const resource = run(join(prefix, "bin/clang"), ["-print-resource-dir"]);
  const sysroot = resolve(root.path), flags = ["--target=" + target, "--sysroot=" + sysroot];
  // The clang of Nix writes no loader into a program.
  return { clang, glibc: root.glibc, cflags: [...flags, "-resource-dir=" + resource, `-ffile-prefix-map=${sysroot}=/sysroot`,
    // debug information names the headers of clang as well
    `-ffile-prefix-map=${resource}=/llvm/lib/clang`], ldflags: [...flags, "-fuse-ld=lld", "-Wl,--dynamic-linker=" + linuxGnu(target).interpreter] };
}

/** Where a path really is, also one that does not exist yet. */
const realPath = path => existsSync(path) ? realpathSync(path) : join(realPath(dirname(path)), basename(path));

/**
 * Writes liblith.a in `dir`, the runtime in one file for what links an archive and not shards: the members of the shards that the
 * manifest there names in `single`. Nothing is compiled for it.
 */
export function singleArchive(dir) {
  const { shards, single } = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  execFileSync("llvm-ar", ["-M"], { cwd: dir, stdio: ["pipe", "inherit", "inherit"],
    input: ["create liblith.a.new", ...single.map(key => "addlib " + shards[key].path), "save", "end", ""].join("\n") });
  renameSync(join(dir, "liblith.a.new"), join(dir, "liblith.a"));
}

/** The slots of what a build of lith-prebuild without features has, by the dependencies that Cargo then resolves. */
function defaultSlots(target, platform, extensions) {
  const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target]));
  return new Set(packageSlots(metadata, platform, extensions).values());
}

/** `inspect` compiles the inspector in: LITH_INSPECT=1, which the build scripts of the crates that read it turn into
 *  cfg(lith_inspect). Those crates and the ones above them differ then, and no symbol name does. */
export function archiveBuild(target, linux, inspect = false) {
  const prefixes = [[process.cwd(), "/lith"], [process.env.CARGO_HOME || join(homedir(), ".cargo"), "/cargo"],
    [process.env.RUSTUP_HOME || join(homedir(), ".rustup"), "/rustup"]];
  if (linux) prefixes.push(["/nix/store", "/toolchain"]);
  if (process.env.CARGO_TARGET_DIR) prefixes.push([resolve(process.env.CARGO_TARGET_DIR), "/target"]);
  // All flavors overwrite the same staticlib. Never replace a checkout's
  // single-archive build, including when packaging for a Darwin host.
  const plainDir = resolve(process.env.CARGO_TARGET_DIR ?? "target", "shards") + (linux ? "-glibc-" + linux.glibc : "");
  const inspectDir = plainDir + "-inspect";
  // The second directory is a copy of the first, so both go by one name, and the flags of the two builds are the same
  const above = prefixes.findLast(([from]) => plainDir.startsWith(from + sep));
  if (above) prefixes.push([inspectDir, above[1] + plainDir.slice(above[0].length)]);
  // The working directory in debug information has its links resolved
  for (const [from, to] of [...prefixes]) if (realPath(from) !== from) prefixes.push([realPath(from), to]);
  const flags = prefixes.map(([from, to]) => "--remap-path-prefix=" + from + "=" + to);
  // Limit new shared monomorphizations. Upstream instantiations can still
  // be consumed by other providers (see shareGenerics below).
  flags.push("-Zshare-generics=no");
  const env = { ...process.env, ZERO_AR_DATE: "1", CARGO_TARGET_DIR: inspect ? inspectDir : plainDir };
  if (inspect) env.LITH_INSPECT = "1";
  else delete env.LITH_INSPECT;
  if (linux) {
    const key = target.replaceAll("-", "_");
    const { clang, glibc, cflags, ldflags } = linux;
    // The directory is named for the C library: C objects compiled with the headers of the build shell are never reused.
    env["CARGO_TARGET_" + key.toUpperCase() + "_LINKER"] = clang;
    for (const arg of ldflags) flags.push("-C", "link-arg=" + arg);
    // cc-rs prefers the spelling with hyphens and concatenates both spellings for flags.
    for (const name of ["CC", "CXX", "AR", "CFLAGS", "CXXFLAGS"]) delete env[name + "_" + target];
    env["CC_" + key] = env["CXX_" + key] = clang;
    env["AR_" + key] = "llvm-ar";
    env["CFLAGS_" + key] = env["CXXFLAGS_" + key] = cflags.join(" ");
    env.CGO_CFLAGS = cflags.join(" ");
    env.CGO_LDFLAGS = ldflags.join(" ");
  }
  if (!target.endsWith("-msvc")) {
    for (const key of ["CFLAGS", "CXXFLAGS"]) {
      const maps = prefixes.map(([from, to]) => "-ffile-prefix-map=" + from + "=" + to).join(" ");
      // inspect-zero passes the production flags to Cargo and then calls the factory.
      if (!(" " + (env[key] || "")).endsWith(" " + maps)) env[key] = ((env[key] || "") + " " + maps).trim();
    }
  }
  const args = ["--locked", "--target", target, "--profile", "lith", "--config", resolve("crates/lith-prebuild/liblith.toml"),
    "--config", "target." + target + ".rustflags=" + JSON.stringify(flags)];
  // Even when TARGET == HOST, build scripts and proc macros still link with the host compiler.
  if (linux) args.push("-Ztarget-applies-to-host", "--config", "target-applies-to-host=false");
  return { args, env };
}

export function archiveFeatures(testProbes = false) {
  return ["superset", ...(testProbes ? ["test-probes"] : [])].join(",");
}

/** Makes `inspect` a copy of `plain`, so that Cargo compiles there only what the inspector changes. It is copied again when it
 *  is missing or `identity` changed; what else is stale, Cargo finds itself. */
export function seedTargetDir(plain, inspect, identity) {
  const stamp = join(inspect, ".seeded");
  if (!existsSync(plain) || existsSync(stamp) && readFileSync(stamp, "utf8") === identity) return false;
  rmSync(inspect, { recursive: true, force: true });
  // Cargo compares times. A file of its own for each, a clone where the file system can: rustc may write one in place
  cpSync(plain, inspect, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  writeFileSync(stamp, identity);
  return true;
}

function compile(target, flavor, testProbes, linux) {
  const features = archiveFeatures(testProbes);
  const { args: common, env } = archiveBuild(target, linux, flavor === "inspect");
  const args = ["rustc", ...common, "-p", "lith-prebuild", "--lib",
    "--features", features, "--message-format=json", "--", "--print=native-static-libs"];
  if (flavor === "inspect") seedTargetDir(archiveBuild(target, linux).env.CARGO_TARGET_DIR, env.CARGO_TARGET_DIR,
    hash(JSON.stringify([readFileSync("Cargo.lock", "utf8"), run("rustc", ["-vV"]), args])));
  const messages = run("cargo", args, env).split("\n").map(line => JSON.parse(line));
  const artifacts = messages.filter(m => m.reason === "compiler-artifact");
  const native = messages.map(m => m.message?.message).find(m => m?.startsWith("native-static-libs:"));
  if (!native) throw Error("rustc did not report native-static-libs");
  const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target,
    "--features", features.split(",").map(f => "lith-prebuild/" + f).join(",")]));
  return { artifacts, metadata, carried: carriedLicenses(messages), native: native.slice(native.indexOf(":") + 1).trim().split(/\s+/) };
}

// Propagate ownership along normal dependency edges. A provider root stops
// propagation from its users. Shared third-party dependencies live in vendor.
export function packageSlots(metadata, platform, extensions = {}) {
  const host = "lapis-" + platform;
  const roots = new Map();
  function own(slot, names) {
    for (const name of names) {
      if (roots.has(name)) throw Error("ambiguous package " + name);
      roots.set(name, slot);
    }
  }
  own("core", ["lith-prebuild", "lith", "lith-db", "lith-abi", "lith-runtime", "lith-hot", "lith-dev-transport", "lith-io", "lith-core", "lith-core-napi", "lith-bytes-rt", "lith-crypto", "lith-crypto-rt", "lith-dbus", "lith-swift"]);
  own("intl", ["lith-intl", "lith-intl-rt"]);
  own("http23-h3", ["lith-http23"]);
  for (const key of ["sqlite", "postgres", "mysql"]) own(key, ["lith-db-" + key]);
  own("lapis-core", ["lapis", "lapis-path", "lapis-edit"]);
  own(host, ["lith-presentation", "lapis-host", "lapis-gpu", "lith-jni", "lith-winrt"]);
  own("lapis-text", ["harfrust", "fontique", "read-fonts", "skrifa", "zeno"]);
  for (const [key, name] of Object.entries(microShards)) own(key, [name]);
  own("dev-inspect", ["lith-inspector"]);
  for (const [key, ext] of Object.entries(extensions)) own(key, ext.packages);
  const nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]));
  const reach = new Map();
  function visit(id, slot) {
    const seen = reach.get(id) ?? new Set();
    if (seen.has(slot)) return;
    seen.add(slot);
    reach.set(id, seen);
    for (const dep of nodes.get(id).deps) {
      if (!dep.dep_kinds.some(k => k.kind === null)) continue;
      const boundary = boundaries.get(dep.pkg);
      visit(dep.pkg, boundary ?? slot);
    }
  }
  const boundaries = new Map(metadata.packages.filter(p => roots.has(p.name)).map(p => [p.id, roots.get(p.name)]));
  const root = metadata.packages.find(p => p.name === "lith-prebuild");
  visit(root.id, "core");
  const slots = new Map();
  for (const [id, users] of reach) {
    slots.set(id, boundaries.get(id) ?? (users.size > 1 || users.has("core") ? "vendor" : [...users][0]));
  }
  return slots;
}

function isCoffImport(member) {
  // Windows COFF import libraries emit descriptor/thunk objects and short import stubs under the target image name (.dll/.exe/.drv/.sys).
  return /\.(?:dll|exe|drv|sys)$/i.test(member.name);
}

function lineage(artifacts, packages, target, cwd) {
  const origins = new Map();
  const sources = new Map();
  function record(file, key, source) {
    for (const member of archiveMembers(readFileSync(file))) {
      if (archiveIndex(member) || member.name === "lib.rmeta") continue;
      const identity = member.name + ":" + hash(member.data);
      if (!sources.has(identity)) sources.set(identity, source);
      const previous = origins.get(identity);
      if (previous && previous !== key) {
        if (isCoffImport(member)) { origins.set(identity, "vendor"); continue; }
        throw Error("ambiguous object " + member.name);
      }
      origins.set(identity, key);
    }
  }
  const sysroot = run("rustc", ["--print", "target-libdir", "--target", target], process.env, cwd);
  for (const file of readdirSync(sysroot)) {
    if (extname(file) === ".rlib") record(join(sysroot, file), "vendor", STD + ":" + file.slice(3).replace(/-[0-9a-f]+\.rlib$/, ""));
  }
  for (const artifact of artifacts) {
    const slot = packages.get(artifact.package_id);
    if (!slot) continue; // host-only build scripts and proc macros
    for (const file of artifact.filenames) if (extname(file) === ".rlib") record(file, slot, artifact.package_id);
  }
  return { origins, sources };
}

export function partition(members, origins, slots) {
  const groups = new Map(Object.keys(slots).map(key => [key, []]));
  const names = new Set();
  const seenImports = new Set();
  const missing = [];
  let shim = false;
  for (const member of members) {
    if (archiveIndex(member)) continue;
    const identity = member.name + ":" + hash(member.data);
    if (isCoffImport(member)) {
      if (seenImports.has(identity)) continue;
      seenImports.add(identity);
    } else {
      if (names.has(member.name)) throw Error("duplicate member " + member.name);
      names.add(member.name);
    }
    let key = origins.get(identity);
    // rustc emits the allocator shim only into staticlibs (never rlibs).
    // Require its entire external definition table, once, independent of CGU name.
    if (!key && !shim && member.data.length >= 20) {
      const symbols = execFileSync("llvm-nm", ["--defined-only", "--extern-only", "--demangle", "--just-symbol-name", "-"],
        { input: member.data, encoding: "utf8" }).trim();
      if (symbols === "__rustc::__rust_no_alloc_shim_is_unstable_v2") {
        key = "core";
        shim = true;
      }
    }
    if (!groups.has(key)) missing.push(member.name);
    else groups.get(key).push(member);
  }
  if (missing.length) throw Error(missing.length + " unclassified: " + missing.slice(0, 15).join(", "));
  return groups;
}

/** The LLVM bitcode in an object, from which the compiler takes inlinable functions. */
export function bitcode(bytes) {
  return objectSection(bytes, "__LLVM", "__bitcode") ?? objectSection(bytes, "", ".llvmbc");
}

// Never pass archive-controlled paths to the filesystem. Sort before assigning
// local names, so that the ar index is independent of Cargo scheduling.
export function pack(temp, key, members, darwin, target) {
  if (!members.length) throw Error("empty shard " + key);
  const file = join(temp, key + ".a");
  const inline = [];
  const rows = memberManifest(members, key, inline, target);
  const keep = new Set(inline.map(m => m.name));
  const files = [];
  let stripped = 0;
  members.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const m of members) {
    const path = join(temp, key + "-" + files.length + ".o");
    writeFileSync(path, m.data);
    if (keep.has(m.name)) {
      if (!bitcode(m.data)?.length) throw Error("missing inline bitcode " + m.name);
    } else if (bitcode(m.data)) {
      run("llvm-objcopy", darwin ? ["--remove-section=__LLVM,__bitcode", "--remove-section=__LLVM,__cmdline", path]
        : ["--remove-section=.llvmbc", "--remove-section=.llvmcmd", path]);
      if (bitcode(readFileSync(path))) throw Error("dead bitcode " + m.name);
      stripped++;
    }
    files.push(key + "-" + files.length + ".o");
  }
  for (let i = 0; i < files.length; i += 300) {
    run("llvm-ar", [...(darwin ? ["--format=darwin"] : []), "rcsD", key + ".a", ...files.slice(i, i + 300)], process.env, temp);
  }
  const bytes = readFileSync(file);
  const packed = archiveMembers(bytes).filter(m => !archiveIndex(m));
  if (packed.length !== members.length || JSON.stringify(memberManifest(packed, key, undefined, target)) !== JSON.stringify(rows))
    throw Error("repack changed archive manifest " + key);
  console.log(key, members.length, "members,", stripped, "stripped,", keep.size, "inline");
  return { rows, sha256: hash(bytes), size: bytes.length, hasManifest: !!rows.length, hasInlineBitcode: !!keep.size };
}

function targetOS(target) {
  const cfg = run("rustc", ["--print", "cfg", "--target", target]);
  const os = cfg.match(/^target_os="([^"]+)"$/m)?.[1];
  if (!os) throw Error("unknown target " + target);
  const description = targetDescription(target);
  if (description.os !== os) throw Error("rustc target mismatch " + target);
  return description.os;
}

// Cargo ownership is too coarse when rustc reuses a std specialization
// from another optional provider. Move that entire CGU once, before packing,
// just as for a shared dependency. Never copy it or link an unrelated provider.
export function shareGenerics(groups, plan, symbols, relocations = data =>
  execFileSync("llvm-objdump", ["-r", "-"], { input: data, encoding: "utf8", maxBuffer: 32 << 20 })) {
  const owner = new Map();
  for (const [slot, members] of groups) for (const m of members) owner.set(m.name, slot);
  const defs = new Map();
  const uses = new Map();
  for (const line of symbols.split("\n")) {
    // llvm-nm -A -P: archive[member]: symbol type value size. Rust v0
    // instantiations end in the instantiating crate's disambiguated name.
    const match = /\[([^\]]+)\]: (_+R\S*?_(?:4core|5alloc|3std)\S*Cs[a-zA-Z0-9]+_\d+\w+) ([TU]) /.exec(line);
    if (!match) continue;
    const [, name, symbol, kind] = match;
    if (kind === "T") defs.set(symbol, name);
    else {
      if (!uses.has(name)) uses.set(name, []);
      uses.get(name).push(symbol);
    }
  }
  const closures = new Map();
  for (const slot of groups.keys()) {
    const closure = new Set([slot]);
    // The inspector is an unconditional addition to every inspect closure.
    if (plan["dev-inspect"]) closure.add("dev-inspect");
    for (const key of closure) for (const dep of plan[key].requires) closure.add(dep);
    closures.set(slot, closure);
  }
  const shared = new Set();
  const pending = new Set();
  const objects = new Map();
  for (const members of groups.values()) for (const m of members) objects.set(m.name, m);
  for (const [member, slot] of owner) {
    for (const symbol of uses.get(member) ?? []) {
      const dep = owner.get(defs.get(symbol));
      if (dep && !plan[dep].always && !closures.get(slot).has(dep)) pending.add(symbol);
    }
  }
  // Follow relocations from the shared function, including local functions
  // in the same object. Following the whole CGU would promote unrelated ICU
  // code sitting beside a single shared sort routine.
  const edges = new Map();
  for (const symbol of pending) {
    const name = defs.get(symbol);
    const dep = owner.get(name);
    if (!dep || plan[dep].always || closures.get("vendor").has(dep)) continue;
    if (!shared.has(name)) {
      shared.add(name);
      const data = objects.get(name).data;
      const relocs = relocations(data);
      let refs;
      for (const line of relocs.split("\n")) {
        if (line.startsWith("RELOCATION RECORDS FOR")) {
          const section = /^RELOCATION RECORDS FOR \[\.text\.(_+R\w+)\]/.exec(line);
          refs = section ? [] : undefined;
          if (section) edges.set(section[1], refs);
        } else if (refs) {
          const target = /^\S+\s+\S+\s+(?:\.text\.)?(_+R\w+)/.exec(line);
          if (target) refs.push(target[1]);
        }
      }
    }
    const local = new Set([symbol]);
    for (const fn of local) for (const ref of edges.get(fn) ?? []) {
      if (defs.has(ref)) pending.add(ref);
      else if (edges.has(ref)) local.add(ref);
    }
  }
  for (const [slot, members] of groups) {
    if (plan[slot].always) continue;
    groups.set(slot, members.filter(m => {
      if (!shared.has(m.name)) return true;
      groups.get("vendor").push(m);
      console.log("shared generic", slot, m.name);
      return false;
    }));
  }
}

// What Cargo built for one flavor, with a digest of every byte split() reads from it. Cargo itself tracks the sources.
function cargoOutput(target, flavor, platform, extensions, testProbes, linux) {
  const { artifacts, metadata, carried, native } = compile(target, flavor, testProbes, linux);
  const root = artifacts.find(a => a.target.name === "lith_prebuild" && a.target.kind.includes("staticlib"));
  const archive = root?.filenames.find(f => [".a", ".lib"].includes(extname(f)));
  if (!archive) throw Error("missing superset staticlib");
  const packages = packageSlots(metadata, platform, extensions);
  const rlibs = artifacts.filter(a => packages.get(a.package_id)).flatMap(a => a.filenames.filter(f => extname(f) === ".rlib")
    .map(f => packages.get(a.package_id) + " " + hash(readFileSync(f)))).sort();
  return { artifacts, metadata, carried, packages, native, archive,
    digest: hash(JSON.stringify([hash(readFileSync(archive)), [...new Set(packages.values())].sort(), rlibs, native, [...carried.values()]])) };
}

function split({ artifacts, metadata, carried, packages, native, archive }, target, flavor, platform, dir, extensions) {
  const plan = standardSlots(platform, extensions);
  plan.core.provides.push("lith:ffi");
  if (flavor === "inspect") plan["dev-inspect"] = { always: false, provides: [], requires: ["core"] };
  const linked = new Set(packages.values());
  for (const key of Object.keys(microShards)) if (!linked.has(key)) delete plan[key];
  const { origins, sources } = lineage(artifacts, packages, target);
  const groups = partition(archiveMembers(readFileSync(archive)), origins, plan);
  const from = new Map([...groups.values()].flat().map(m => [m, sources.get(m.name + ":" + hash(m.data))]).filter(([, source]) => source !== undefined));
  const origin = memberPackages(groups, from, metadata);
  const licenses = {};
  shareGenerics(groups, plan, run("llvm-nm", ["-A", "-g", "-P", "--no-sort", archive]));
  const shards = {};
  const summary = [];
  const symbols = {};
  mkdirSync(dir);
  for (const [slot, members] of groups) {
    const { rows, ...descriptor } = pack(dir, slot, members, ["ios", "macos"].includes(platform), darwinTarget(target));
    const { always, requires, provides } = plan[slot];
    const keys = new Set(provides);
    for (const row of rows) {
      if (row.k === "module") keys.add(row.m);
      summary.push({ shard: slot, row });
    }
    shards[slot] = { always, requires, provides: [...keys], ...descriptor, nativeLibs: [] };
    symbols[slot] = memberSymbols(members);
    licenses[slot] = members.filter(m => objectSymbols(m.data).defined.length > 0).map(m => origin.get(m));
  }
  // Keep paired framework flags intact and in rustc's order. Assign explicit
  // link declarations to their provider and the toolchain defaults to vendor.
  // rustc names the shared unwinder, and lith-runtime takes the static one (its link rows)
  const normalizeLib = (flag) => platform === "linux" && flag === "-lgcc_s" ? "-lgcc_eh" : platform === "windows" && !flag.startsWith("-") && flag.toLowerCase().endsWith(".lib")
    ? "-l" + flag.slice(0, -4).toLowerCase() : flag;
  const claims = new Map();
  for (const { shard, row } of summary) {
    if (row.k !== "link" || row.os !== platform || (!row.lib && !row.framework)) continue;
    const flag = row.lib ? "-l" + (platform === "windows" ? row.lib.toLowerCase() : row.lib) : "-framework " + row.framework;
    claims.set(flag, claims.has(flag) ? "vendor" : shard);
  }
  const expected = new Set();
  for (let i = 0; i < native.length; i++) {
    const raw = native[i] === "-framework" ? "-framework " + native[++i] : native[i];
    if (!raw || raw.startsWith("/defaultlib:") || raw.startsWith("-defaultlib:")) continue;
    const flag = normalizeLib(raw);
    expected.add(flag);
    shards[claims.get(flag) ?? "vendor"].nativeLibs.push(...flag.split(" "));
  }
  for (const flag of claims.keys()) if (!expected.has(flag)) throw Error("link row absent from rustc: " + flag);
  console.log(target, flavor, groups.size, "shards, 0 unclassified, 0 duplicate");
  return { shards, summary, symbols, licenses, metadata, carried };
}

// Per archive member (pack's sorted order), the global symbols it defines and the
// strong references it makes. A member defining nothing can never be extracted.
export function memberSymbols(members) {
  return members.map(m => objectSymbols(m.data)).filter(s => s.defined.length > 0)
    .map(s => ({ defined: [...new Set(s.defined)].sort(), undefined: [...new Set(s.undefined)].sort() }));
}

// The driver resolves the link closure over these tables (prefix.ts linkShards).
// References no shard of any flavor defines (libc, the program) never select a
// shard, so they are dropped here rather than in every link.
export function symbolTables(tables) {
  const defined = new Set();
  for (const members of Object.values(tables)) for (const m of members) for (const s of m.defined) defined.add(s);
  return Object.fromEntries(Object.entries(tables).map(([key, members]) =>
    [key, members.map(m => ({ defined: m.defined, undefined: m.undefined.filter(s => defined.has(s)) }))]));
}

export function stampArchive(archive, sources, bytes = readFileSync(archive), glibc = undefined) {
  writeFileAtomicSync(archiveStampPath(archive), JSON.stringify({ sources, sha256: hash(bytes), glibc }), 0o644);
}

/** The shards in `dest` were packed by these `tools` from exactly the Cargo output `digestOf(flavor)`, and no file changed since. */
export function shardsCurrent(dest, tools, digestOf) {
  if (!existsSync(join(dest, stampName))) return false;
  const have = JSON.parse(readFileSync(join(dest, stampName), "utf8"));
  return have.tools === tools
    && Object.entries(have.files).every(([file, sha]) => existsSync(join(dest, file)) && hash(readFileSync(join(dest, file))) === sha)
    && Object.entries(have.flavors).every(([flavor, digest]) => digestOf(flavor) === digest);
}

/** Why the shards in `dest` are not those of the checkout with these `sources`, without asking Cargo; undefined when they are. */
export function shardsProblem(dest, sources) {
  if (!existsSync(join(dest, stampName))) return "nothing says which sources they were built from";
  const have = JSON.parse(readFileSync(join(dest, stampName), "utf8"));
  if (have.sources !== sources) return "built from other sources";
  const file = Object.keys(have.files).find(file => !existsSync(join(dest, file)) || fileHash(join(dest, file)) !== have.files[file]);
  return file && file + " is missing or was changed";
}

export function stampShards(dest, tools, flavors, files, sources) {
  writeFileAtomicSync(join(dest, stampName), JSON.stringify({ sources, tools, flavors,
    files: Object.fromEntries(files.map(file => [file, hash(readFileSync(join(dest, file)))])) }), 0o644);
}

// Everything besides Cargo's output that decides the bytes of the shards: this packer, the LLVM tools it runs, its arguments.
function packerIdentity(...args) {
  const driver = packer.map(file => new URL("../../" + file, import.meta.url));
  const files = [new URL(import.meta.url), ...driver, ...licenseInputs(), ...NAPI_TABLES.map(name => join("crates/lith-core/src/napi/exports", name))];
  return hash(JSON.stringify([args, files.map(file => hash(readFileSync(file))), run("rustc", ["-vV"]),
    ...["llvm-ar", "llvm-nm", "llvm-objcopy", "llvm-objdump"].map(tool => run(tool, ["--version"]))]));
}

export function cleanStaleProduceDirs(dest) {
  const cutoff = Date.now() - 86_400_000;
  for (const name of readdirSync(dest)) {
    const match = /^\.produce-(?:([1-9]\d*)-)?[a-zA-Z0-9]{6}$/.exec(name);
    if (!match) continue;
    const path = join(dest, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) continue;
    if (match[1] ? alive(Number(match[1])) : stat.mtimeMs >= cutoff) continue;
    rmSync(path, { recursive: true, force: true });
  }
}

export function produce(target, prefix, lithVersion, extensions = {}, { testProbes = false, linux } = {}) {
  const platform = targetOS(target);
  const dest = resolve(prefix, "lib/lith", target);
  mkdirSync(join(dest, "shards"), { recursive: true });
  const tools = packerIdentity(target, lithVersion, extensions, testProbes, linux);
  const sources = archiveSources(process.cwd());
  const output = flavor => cargoOutput(target, flavor, platform, extensions, testProbes, linux);
  if (shardsCurrent(dest, tools, flavor => output(flavor).digest)) {
    console.log(target, "shards are current");
    // Other sources, the same Cargo output: only the stamp is new
    const have = JSON.parse(readFileSync(join(dest, stampName), "utf8"));
    if (have.sources !== sources) writeFileAtomicSync(join(dest, stampName), JSON.stringify({ ...have, sources }), 0o644);
    return JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8"));
  }
  rmSync(join(dest, stampName), { force: true });
  const digestsOf = {};
  // Cargo writes every flavor to one path: split each before building the next.
  const build = flavor => {
    const built = output(flavor);
    digestsOf[flavor] = built.digest;
    return split(built, target, flavor, platform, join(temp, flavor), extensions);
  };
  cleanStaleProduceDirs(dest);
  const temp = mkdtempSync(join(dest, `.produce-${process.pid}-`));
  try {
    const plain = build("plain");
    const inspect = build("inspect");
    const digests = build => Object.fromEntries(Object.entries(build.shards)
      .map(([key, d]) => [key, hash(JSON.stringify(d))]));
    const flavors = {
      plain: { replace: {}, add: [] },
      inspect: { replace: replacements(digests(plain), digests(inspect)), add: ["dev-inspect"] },
    };
    const shards = {};
    const entries = [];
    const raw = {};
    const catalog = licenseCatalog([plain, inspect].flatMap(b => b.metadata.packages), run("rustc", ["--print", "sysroot"]), /^rustc (\S+)/.exec(run("rustc", ["--version"]))[1],
      new Map([plain, inspect].flatMap(b => [...b.carried])));
    for (const [flavor, build] of [["plain", plain], ["inspect", inspect]]) {
      for (const [slot, d] of Object.entries(build.shards)) {
        const key = flavors[flavor].replace[slot] ?? slot;
        if (shards[key]) continue;
        const path = "shards/" + key + ".a";
        renameSync(join(temp, flavor, slot + ".a"), join(dest, path));
        shards[key] = { path, symbols: "shards/" + key + ".symbols.bin", ...d };
        raw[key] = build.symbols[slot];
        catalog.add(key, build.licenses[slot]);
        for (const item of build.summary) if (item.shard === slot) entries.push({ ...item.row, shard: key });
      }
    }
    for (const [key, members] of Object.entries(symbolTables(raw))) {
      const bytes = encodeSymbolIndex(members);
      const back = decodeSymbolIndex(bytes, key);
      for (let m = 0; m < members.length; m++) {
        const same = (got, want) => got.length === want.length && want.every((s, i) => back.name(got[i]) === s);
        if (!same(back.definitions(m), members[m].defined) || !same(back.references(m), members[m].undefined))
          throw Error("symbol index round trip changed member " + m + " of " + key);
        for (const name of members[m].defined) {
          const first = back.find(new TextEncoder().encode(name));
          if (first < 0 || first > m) throw Error("symbol index cannot find " + name + " in " + key);
        }
      }
      shards[key].symbolsSha256 = hash(bytes);
      writeFileSync(join(temp, key + ".symbols.bin"), bytes);
      renameSync(join(temp, key + ".symbols.bin"), join(dest, shards[key].symbols));
    }
    const runtime = entries.find(e => e.k === "runtime");
    if (!runtime) throw Error("missing runtime ABI");
    // shards of the plain flavor only: the inspector is a dependency of every build, and empty in this one
    const defaults = defaultSlots(target, platform, extensions), single = Object.keys(plain.shards).filter(slot => defaults.has(slot)).sort();
    const manifest = { schemaVersion: 1, lithVersion, target, glibc: linux?.glibc, rustcCommit: run("rustc", ["--version"]),
      cpuBaseline: runtime.cpu, abiSummaryFile: "abi-manifest.json", shards, flavors, single };
    mkdirSync(join(dest, "exports"), { recursive: true });
    for (const name of NAPI_TABLES) {
      writeFileSync(join(temp, name), readFileSync(join("crates/lith-core/src/napi/exports", name)));
      renameSync(join(temp, name), join(dest, "exports", name));
    }
    const licenses = catalog.json();
    if (licenses.missing.length) console.warn("warning: no license text for " + licenses.missing.join(", ") + " (crates/lith-prebuild/licenses/sources.json)");
    writeFileSync(join(temp, "licenses.json"), licenses.text);
    renameSync(join(temp, "licenses.json"), join(dest, "licenses.json"));
    for (const [name, data] of [["abi-manifest.json", entries], ["manifest.json", manifest]]) {
      writeFileSync(join(temp, name), JSON.stringify(data, null, 2) + "\n");
      renameSync(join(temp, name), join(dest, name));
    }
    singleArchive(dest);
    stampShards(dest, tools, digestsOf, ["manifest.json", "abi-manifest.json", "licenses.json", "liblith.a", ...NAPI_TABLES.map(name => "exports/" + name),
      ...Object.values(shards).flatMap(shard => [shard.path, shard.symbols])], sources);
    return manifest;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [target, prefix, version = "dev"] = process.argv.slice(2);
  if (!target || !prefix) throw Error("expected <target> <prefix> [version]");
  produce(target, prefix, version);
}

// Cargo metadata enables features across the workspace, so qualify the build's package features.
export function archiveMetadataArgs(cargoArgs) {
  const at = cargoArgs.indexOf("-p");
  const pkg = at < 0 ? undefined : cargoArgs[at + 1];
  const features = cargoArgs.flatMap((arg, i) => {
    const value = arg === "--features" ? cargoArgs[i + 1] : arg.startsWith("--features=") ? arg.slice(11) : "";
    return value.split(/[,\s]+/).filter(Boolean).map(f => pkg && !f.includes("/") ? pkg + "/" + f : f);
  });
  return { pkg, args: features.length ? ["--features", features.join(",")] : [] };
}

const checkout = resolve(import.meta.dirname, "../..");

/** licenses.json, the symbol index and the stamp beside `archive`, one that is not split into shards: Android's, and those for `lith build --lib`.
 * `cargoArgs` and `env`: those it was built with; Cargo has nothing left to build. */
export function archiveLicenses(target, archive, cargoArgs, { root = checkout, env = process.env, glibc = undefined } = {}) {
  const typelith = archiveSources(checkout);
  const dest = dirname(archive);
  const messages = run("cargo", ["build", ...cargoArgs, ...(cargoArgs.includes("--target") ? [] : ["--target", target]), "--message-format=json"], env, root).split("\n").map(line => JSON.parse(line));
  const artifacts = messages.filter(m => m.reason === "compiler-artifact");
  const { pkg, args } = archiveMetadataArgs(cargoArgs);
  const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target, ...args], env, root));
  const id = pkg === undefined ? metadata.resolve.root : metadata.packages.find(p => p.name === pkg && metadata.workspace_members.includes(p.id))?.id;
  if (!id) throw Error("cannot identify archive crate in " + root + " (expected -p <package>)");
  const bytes = readFileSync(archive);
  const members = archiveMembers(bytes).filter(m => !archiveIndex(m));
  const { sources } = lineage(artifacts, new Map(metadata.packages.map(p => [p.id, "vendor"])), target, root);
  const from = new Map(members.map(m => [m, sources.get(m.name + ":" + hash(m.data))]).filter(([, source]) => source !== undefined));
  const packages = memberPackages(new Map([["liblith", members]]), from, metadata, id);
  const catalog = licenseCatalog(metadata.packages, run("rustc", ["--print", "sysroot"], process.env, root), /^rustc (\S+)/.exec(run("rustc", ["--version"], process.env, root))[1], carriedLicenses(messages));
  catalog.add("liblith", members.filter(m => objectSymbols(m.data).defined.length > 0).map(m => packages.get(m)));
  const { missing, text } = catalog.json();
  if (missing.length) console.warn("warning: no license text for " + missing.join(", ") + " (crates/lith-prebuild/licenses/sources.json)");
  writeFileSync(join(dest, "liblith.symbols.bin"), encodeSymbolIndex(symbolTables({ liblith: memberSymbols(members) }).liblith));
  writeFileSync(join(dest, "licenses.json"), text);
  stampArchive(archive, typelith, bytes, glibc);
  console.log(target, members.length, "members,", from.size, "of a known package");
}
