import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { produce } from "../build/liblith-cas.mjs";
import { coreReasons, auditSymbols, explainedIn } from "./privacy.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
export function run(cmd, args) {
  execFileSync(cmd, args, { stdio: "inherit" });
}
export function audit(file, target, uses, needs, providers) {
  const symbols = execFileSync("llvm-nm", ["-u", file], { encoding: "utf8", maxBuffer: 64 << 20 });
  auditSymbols(symbols, target.rustTriple, explainedIn(file, uses), needs, providers);
  console.log("PASS llvm-nm -u", file, "no undeclared imports");
}

// Keep Rust's codegen units intact. Native objects are taken from the host
// build's own archives, including any new ObjC members added by build.rs.
export function install(prefix, target) {
  const { rustTriple: rust, sdkName, llvmTriple } = target;
  const { shards: catalog } = produce(rust, prefix, "dev", {}, { lapis: true });
  const dest = join(prefix, "lib/lith", rust);
  const shards = join(dest, "shards");
  const temp = mkdtempSync(join(dest, ".prepare-"));
  try {
    const descriptors = [];
    for (const [key, info] of Object.entries(catalog)) {
      const file = join(dest, info.path);
      const data = readFileSync(file);
      if (hash(data) !== info.sha256) throw Error("invalid Darwin shard digest " + key);
      const privacy = info.always ? coreReasons : [];
      audit(file, target, privacy, undefined, info.always ? [] : info.provides);
      const compressed = zstdCompressSync(data);
      const distribution = "liblith-" + key + ".a.zst";
      writeFileSync(join(temp, distribution), compressed);
      descriptors.push({ key, target: rust, ...info, distribution, compressedSha256: hash(compressed), privacy });
    }
    // The prefix has that of the host, and lith is linked with it: another one would make lith out of date
    const allocator = join(dest, "lithalloc.o"), own = rust === hostTriple(process.platform, process.arch) && existsSync(allocator);
    if (!own) run("xcrun", ["--sdk", sdkName, "clang", "-target", llvmTriple, "-O2", "-c",
      "crates/lith-runtime/allocator/system.c", "-o", join(temp, "lithalloc.o")]);
    for (const d of descriptors) {
      renameSync(join(temp, d.distribution), join(shards, d.distribution));
    }
    if (!own) renameSync(join(temp, "lithalloc.o"), allocator);
    writeFileSync(join(shards, "distribution.json"), JSON.stringify(descriptors, null, 2));
    cpSync("crates/lapis-host/include", join(dest, "include"), { recursive: true });
    return descriptors;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
