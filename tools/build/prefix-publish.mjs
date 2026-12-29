// Publishing into the toolchain prefix (tools/lith-native.mjs assemblePrefix). Several assemblies of one checkout's prefix
// run at once (two tests, two tools of one slot, a test beside `lith-native.mjs build`), so every entry is published
// atomically: built under a private name in the same directory and renamed over its path. A reader then sees the old entry
// or the new one, never a missing one, and two assemblies never collide: `rm` + `symlink` lost that race with EEXIST on
// bin/ld.lld (e2e-app-lapis).
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Runs `make(temp)` on a fresh name beside `path`, then renames that over `path`. */
function publish(path, make) {
  mkdirSync(dirname(path), { recursive: true });
  const dir = mkdtempSync(join(dirname(path), ".install-"));
  const temp = join(dir, "entry");
  try {
    make(temp);
    try {
      renameSync(temp, path);
    } catch (e) {
      // A directory in the way (a tree an older layout copied there), or Windows EPERM on existing junction/file: remove it first
      if (e.code !== "EISDIR" && e.code !== "ENOTEMPTY" && e.code !== "EEXIST" && e.code !== "EPERM") throw e;
      rmSync(path, { recursive: true, force: true });
      renameSync(temp, path);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Makes `path` a symlink to `target` (directory junction or file copy fallback on Windows when symlinks need elevation). */
export function publishLink(target, path) {
  let current;
  try { current = readlinkSync(path); } catch {}
  if (current === target) return;
  if (process.platform === "win32") {
    const isDir = statSync(target).isDirectory();
    if (isDir) {
      publish(path, (temp) => {
        try { symlinkSync(target, temp, "junction"); }
        catch { cpSync(target, temp, { recursive: true }); }
      });
    } else {
      publish(path, (temp) => {
        try { symlinkSync(target, temp, "file"); }
        catch { copyFileSync(target, temp); }
      });
    }
    return;
  }
  publish(path, (temp) => symlinkSync(target, temp));
}

/** Makes `path` a copy of `source` (a product whose own tree may be disposed of). */
export function publishCopy(source, path) {
  publish(path, (temp) => copyFileSync(source, temp));
}

/** Makes `path` hold `text`, unless it already does. */
export function publishText(path, text) {
  let current;
  try { current = readFileSync(path, "utf8"); } catch {}
  if (current === text) return;
  publish(path, (temp) => writeFileSync(temp, text));
}

/** Makes `path` the file `build(temp)` writes to the private name it is given. */
export function publishBuilt(path, build) {
  publish(path, build);
}
