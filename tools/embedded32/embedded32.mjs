import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, createReadStream, existsSync, globSync, mkdirSync,
  mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { defaultCacheDir } from "../../packages/host-node/src/cache-root.mjs";
import emulators from "./embedded32.json" with { type: "json" };

const target = "thumbv8m.main-none-eabihf";
// Not LITH_CACHE_DIR: a step of the gates runs with one of its own, and has to find what `setup` put there without it
const cache = join(defaultCacheDir({}), "embedded32");
const emulator = emulators[`${process.platform}-${process.arch}`];
const host = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();

function rustStd() {
  const file = join(host, "lib/rustlib/multirust-channel-manifest.toml");
  if (!existsSync(file)) return;
  const header = `[pkg.rust-std.target."${target}"]`;
  const section = readFileSync(file, "utf8").split(header)[1]?.split("\n[")[0];
  const url = section?.match(/^xz_url = "(https:\/\/[^"]+)"$/m)?.[1];
  const sha256 = section?.match(/^xz_hash = "([a-f0-9]{64})"$/m)?.[1];
  if (url && sha256) return { url, sha256 };
}

function executable(path) {
  try { accessSync(path, constants.X_OK); return true; }
  catch { return false; }
}

function hasCore(root) {
  const cwd = join(root, "lib/rustlib", target, "lib");
  return existsSync(cwd) && globSync("libcore-*.rlib", { cwd }).length > 0;
}

function hasQemu(root) {
  return executable(join(root, "usr/bin/qemu-system-arm")) &&
    executable(join(root, "lib/ld-linux-aarch64.so.1"));
}

// Only setup reaches this function. Publish a complete component in one rename.
async function stage(dist, ready, extract) {
  const root = join(cache, dist.sha256);
  if (ready(root)) return;
  mkdirSync(cache, { recursive: true });
  const tmp = mkdtempSync(join(cache, ".setup-"));
  try {
    console.error(`embedded32: ${dist.url} -> ${root}`);
    const archive = join(tmp, "dist.tar.xz");
    execFileSync("curl", ["-fsSL", dist.url, "-o", archive], { stdio: "inherit" });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest("hex") !== dist.sha256) throw Error(`checksum mismatch for ${dist.url}`);
    const component = extract(tmp);
    if (!ready(component)) throw Error(`incomplete component in ${dist.url}`);
    try { renameSync(component, root); }
    catch (e) { if (!ready(root)) throw e; } // Concurrent setup won.
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function extractStd(cwd) {
  execFileSync("tar", ["-xJf", "dist.tar.xz"], { cwd, stdio: "inherit" });
  return join(cwd, `rust-std-nightly-${target}/rust-std-${target}`);
}

function extractSdk(cwd) {
  // The SDK contains a self-extracting installer. Read its payload without running it.
  const prefix = "./sysroots/aarch64-pokysdk-linux";
  execFileSync("bash", ["-o", "pipefail", "-c", `
    tar -xOJf dist.tar.xz | LC_ALL=C sed '1,/^MARKER:$/d' |
      tar -xJf - --wildcards "${prefix}/usr/bin/qemu-system-arm" "${prefix}/lib/*.so*" "${prefix}/usr/lib/*.so*"
  `], { cwd, stdio: "inherit" });
  return join(cwd, prefix);
}

const action = process.argv[2];
if (action !== "check" && action !== "setup") throw Error("usage: node tools/embedded32/embedded32.mjs check|setup");
const installed = hasCore(host);
const onPath = process.env.PATH.split(delimiter).some(dir => executable(join(dir, "qemu-system-arm")));
const std = installed ? undefined : rustStd();
if (action === "setup") {
  if (std) await stage(std, hasCore, extractStd);
  if (!onPath && emulator) await stage(emulator, hasQemu, extractSdk);
}

const sysroot = std && join(cache, std.sha256);
const sdk = emulator && join(cache, emulator.sha256);
// The tools of LLVM are those of LITH_LLVM, as everywhere; without it those of PATH. `setup` stages none of them.
const llvmDirs = process.env.LITH_LLVM ? [process.env.LITH_LLVM] : process.env.PATH.split(delimiter);
const llvm = action === "check" ? ["clang", "llvm-readelf", "llvm-nm"].filter(tool => !llvmDirs.some(dir => executable(join(dir, tool)))) : [];
const missing = [];
if (!installed && !(sysroot && hasCore(sysroot))) missing.push(`rust-std (${target})`);
if (!onPath && !(sdk && hasQemu(sdk))) missing.push("qemu-system-arm");
if (missing.length + llvm.length) {
  const advice = [...missing.length ? ["run node tools/embedded32/embedded32.mjs setup"] : [],
    ...llvm.length ? ["set LITH_LLVM to the bin of an LLVM (tools/build/llvm-release.mjs)"] : []];
  if (action === "setup") throw Error(`cannot stage ${missing.join(", ")}: need a rustup distribution manifest and Linux arm64 for bundled QEMU`);
  console.error(`NOT-RUN embedded32: missing ${[...missing, ...llvm].join(", ")}; ${advice.join("; ")}`);
  process.exitCode = 2;
} else if (action === "check") {
  console.log([target, sysroot ?? host, onPath ? "-" : sdk].join("\n"));
}
