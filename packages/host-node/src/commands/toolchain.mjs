import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { tempPathFor, writeFileAtomicSync } from "../atomic-file.mjs";
import { directories } from "./cache.mjs";
import { digest } from "./source.mjs";

export const toolchainIO = {
  platform: process.platform, arch: process.arch, join, dirname, resolve,
  read: readFileSync, digest, decompress: zstdDecompressSync, exists: existsSync,
  dirs: path => directories(path).filter(item => item.isDirectory()).map(item => item.name),
  size: path => statSync(path, { throwIfNoEntry: false })?.size,
  mkdir: path => mkdirSync(path, { recursive: true }),
  write: writeFileAtomicSync, chmod: chmodSync,
  publish(cas, path) {
    const tmp = tempPathFor(path);
    try {
      linkSync(cas, tmp);
      renameSync(tmp, path);
    } finally { rmSync(tmp, { force: true }); }
  },
};
