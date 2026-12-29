import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { tempPathFor, writeFileAtomicSync } from "../atomic-file.mjs";
import { directories } from "./cache.mjs";
import { digest } from "./source.mjs";

export const toolchainIO = {
  platform: process.platform, arch: process.arch, join, dirname, resolve,
  read: readFileSync, digest, decompress: zstdDecompressSync, gunzip: gunzipSync, exists: existsSync,
  dirs: path => directories(path).filter(item => item.isDirectory()).map(item => item.name),
  files: path => directories(path).filter(item => item.isFile()).map(item => item.name),
  size: path => statSync(path, { throwIfNoEntry: false })?.size,
  mkdir: path => mkdirSync(path, { recursive: true }),
  write: writeFileAtomicSync, temp: tempPathFor, rename: renameSync,
  remove: path => rmSync(path, { recursive: true, force: true }),
  link(target, path) {
    if (process.platform === "win32") return false;
    symlinkSync(target, path);
    return true;
  },
};
