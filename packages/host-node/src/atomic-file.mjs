// Crash-safe publication of the Node host's files under the shared cache root (tier0 entries through DriverHost.writeFileAtomic,
// the host-hashes memo, built tools: the allocator object, the ORC remote shim, the Intl data generator) and of tools' small
// state files (tools/lib/joblock.mjs). A reader sees the whole file or no file: the bytes go to a unique temp in the same directory,
// are fsynced, and only then renamed over the final name (a crash used to leave 0-byte entries). The tier0 entries
// alone are not fsynced: their checksum makes such an entry a miss.
// The directory is not fsynced: after a power loss the rename may be lost, which is a miss, never a partial entry.
// The native host gets the same guarantee from lith:fs `writeFileSync(path, data, { atomic: true })` (crates/lith-io fs/ops.rs).
import { closeSync, fsyncSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs";

import { TempNames } from "../../compiler/src/driver/project/host-support.ts";

const temps = new TempNames(process.pid);

/** A unique temp name beside `path` (same directory: the rename stays on one file system). */
export const tempPathFor = (path) => temps.next(path);

/**
 * Writes `data` as `path` atomically and durably; on failure `path` is untouched and the temp is gone. `durable` false leaves
 * the flush to the system: for files whose reader detects one that a power loss cut or emptied.
 */
export function writeFileAtomicSync(path, data, mode = 0o666, durable = true) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const tmp = tempPathFor(path);
  try {
    const fd = openSync(tmp, "wx", mode);
    try {
      let at = 0;
      while (at < bytes.length) at += writeSync(fd, bytes, at, bytes.length - at);
      if (durable) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Publishes `tmp`, a whole file another program wrote (a compiler's `-o`, a copy), as `path`: fsync, then rename. */
export function publishFileSync(tmp, path) {
  try {
    const fd = openSync(tmp, process.platform === "win32" ? "r+" : "r"); // FlushFileBuffers needs write access
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** A published build product counts only when non-empty: a 0-byte file (a crashed writer before fsync) is removed, i.e. a miss. */
export function publishedFileExists(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (st === undefined) return false;
  if (st.size > 0) return true;
  rmSync(path, { force: true });
  return false;
}
