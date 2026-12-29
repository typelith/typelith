import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { readIfExists } from "./host-support.ts";

interface ReadIO {
  readonly bytes: (path: string) => Uint8Array;
  readonly text: (path: string) => string;
  readonly stat: (path: string) => { isFile(): boolean; isDirectory(): boolean };
  readonly realpath: (path: string) => string;
}

// Links are followed, so a dangling one is missing. A directory is not a missing file: reading its bytes fails.
export function createReadonlyFs(io: ReadIO): ReadonlyFileSystem {
  return {
    readFileBytes: path => readIfExists(io.bytes, path),
    readFileUtf8: path => readIfExists(io.text, path),
    fileExists: path => readIfExists(io.stat, path)?.isFile() ?? false,
    directoryExists: path => readIfExists(io.stat, path)?.isDirectory() ?? false,
    realpath: io.realpath,
  };
}
