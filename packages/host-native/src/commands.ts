import { decodePacket } from "../../compiler/src/host/cdp.ts";
import { existsSync, lstatSync, statSync, readdirSync, readFileSync, writeFileSync,
  rmSync, renameSync, symlinkSync, chmodSync } from "lith:fs";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "./host-path.ts";
import { env, spawnSync } from "lith:process";
import { homedir } from "lith:os";
import type { DriverHost } from "../../compiler/src/driver/host.ts";
import type { CommandIO } from "../../compiler/src/driver/commands/run.ts";
import type { Template } from "../../compiler/src/driver/commands/project.ts";
import { hash, toHex } from "lith:crypto";
import { gunzipSync, zstdDecompressSync } from "lith:compress";
import { type ToolchainIO } from "../../compiler/src/host/commands/toolchain.ts";
import { type SuiteIO } from "../../compiler/src/host/commands/suite.ts";
import { type CacheIO, directories } from "../../compiler/src/host/commands/cache.ts";

const suiteIO: SuiteIO = {
  existsSync, writeFileSync, dirname, basename, join, relative, resolve, sep,
  isDirectory: path => statSync(path).isDirectory(),
  children: path => readdirSync(path, { withFileTypes: true }).filter(e => !e.isSymbolicLink()).map(e => e.name),
  runBench: (binary, cwd) => spawnSync(binary, [], { cwd, encoding: "utf8", env: { ...env, LITH_BENCH_METRICS: "1" } }),
};

export function commandIO(host: DriverHost, prefix: string, compilerSrc: string): CommandIO {
  const io: CacheIO = {
    dirname, join, renameSync, tempPathFor: path => host.cacheFs.temp(path),
    stat: path => lstatSync(path, { throwIfNoEntry: false }),
    entries: path => readdirSync(path, { withFileTypes: true }),
    remove: path => rmSync(path, { recursive: true }),
  };
  const manager: ToolchainIO = {
    platform: host.platform, arch: host.arch, dirname, join, resolve, exists: existsSync, read: host.readFile,
    digest: bytes => toHex(hash("sha256", bytes)),
    decompress: zstdDecompressSync,
    gunzip: bytes => gunzipSync(bytes),
    dirs: path => directories(io, path).filter(item => item.isDirectory()).map(item => item.name),
    files: path => directories(io, path).filter(item => item.isFile()).map(item => item.name),
    size: path => statSync(path, { throwIfNoEntry: false })?.size,
    mkdir: host.mkdirp,
    temp: path => host.cacheFs.temp(path), rename: renameSync,
    remove: path => rmSync(path, { recursive: true, force: true }),
    link(target, path) {
      if (host.platform === "win32") return false;
      symlinkSync(target, path);
      return true;
    },
    write(path, data, mode) {
      host.writeFileAtomic(path, data);
      if (mode !== undefined) chmodSync(path, mode);
    },
  };
  return {
    suite: suiteIO, manager, cache: io, delimiter, homedir, prefix,
    templates: () => decodePacket(readFileSync(join(compilerSrc, "driver/commands/templates.json"), "utf8")) as Record<string, Template>,
    lstat: path => lstatSync(path, { throwIfNoEntry: false }),
    create: (path, text) => writeFileSync(path, text, { flag: "wx" }),
  };
}
