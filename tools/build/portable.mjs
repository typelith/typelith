// What a release must not say: where, by whom and on which machine it was built.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { darwinTarget } from "../../packages/compiler/src/driver/packaging/mobile.ts";
import { archiveIndex, archiveMembers, verifyDarwinObject } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { bitcode } from "./liblith-cas.mjs";

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Fails when Mach-O code in the file `path` of a release needs a newer macOS than the documented one, or is of another system. */
export function checkMacosMinimum(path, data) {
  const machO = bytes => bytes.length >= 32 && bytes.readUInt32LE(0) === 0xfeedfacf;
  if (data.toString("latin1", 0, 8) === "!<arch>\n") {
    const members = archiveMembers(data).filter(m => !archiveIndex(m)).map(m => ({ name: m.name, data: Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength) }));
    for (const m of members) if (machO(m.data)) verifyDarwinObject(m.data, `${path}(${m.name})`, darwinTarget("aarch64-apple-darwin"), "archive");
  } else if (machO(data)) {
    const type = data.readUInt32LE(12); // MH_OBJECT 1, MH_EXECUTE 2, MH_DYLIB 6
    verifyDarwinObject(data, path, darwinTarget("aarch64-apple-darwin", type === 6 ? "library" : "binary"), type === 1 ? "object" : "linked");
  }
}

/** Strings that look like a path of a build machine and are none, whole, and what they are. */
const HARMLESS = new Map([
  ["/org/a11y/atspi/accessible/root/org/a11y/atspi/accessible/", "two object paths of AT-SPI side by side"],
  ["/home/u", "tests of the asset cache and of the font directories"],
  ["/home/u/Library/Caches/demo/lith-assets", "tests of the asset cache"],
  ["/home/u/.cache/demo/lith-assets", "tests of the asset cache"],
  ["/home/u/.config/fontconfig/fonts.conf", "tests of the font directories"],
  ["/home/u/.local/share/fonts/NotoColorEmoji.ttf", "tests of the font directories"],
  ["/home/u/.local/share/fonts", "tests of the font directories"],
  ["/home/u/.fonts", "tests of the font directories"],
  ["///home/someone/project/src/components/main.tsx", "a test of the inspector"],
  ["/Users/me/picked.txt", "a test of the file picker"],
  ["//www.currency-iso.org/en/home/tables/table-a1.html", "a link in a comment of the library of TypeScript"],
]);

/** The expression for all of it. `dirs`: more directories of this build. `host` "" where text that people wrote may hold the same word. */
export function machineNames(dirs = [], { host = hostname(), user = userInfo().username, temp = tmpdir() } = {}) {
  const real = dir => { try { return realpathSync(dir); } catch { return dir; } };
  const paths = ["/nix/store/", "/opt/homebrew/", "/Volumes/", "/private/tmp", "/private/var", "/root/", ...[...dirs, temp].flatMap(dir => [dir, real(dir)]).filter(dir => dir !== "/tmp")];
  const names = [host, host.split(".")[0]].filter(Boolean).map(name => `(?<![A-Za-z0-9_-])${escaped(name)}(?![A-Za-z0-9_-])`);
  return new RegExp([...new Set(paths)].map(escaped).concat("/(?:home|Users)/[A-Za-z0-9._-]", names, `(?<![A-Za-z0-9._-])${escaped(user)}@`, `/${escaped(user)}(?=/)`).join("|"), "g");
}

/** What `data`, a file of the release, says of the machine. Archives in it are not compressed, so this sees their members too. */
export function machineTraces(data, names) {
  const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1"), found = new Set();
  for (const { index } of text.matchAll(names)) {
    // The whole path that it is part of
    const start = index - /[\w.\/@+~-]*$/.exec(text.slice(Math.max(0, index - 200), index))[0].length;
    found.add(/^[\w.\/@+~-]+/.exec(text.slice(start, start + 400))[0]);
  }
  return [...found].filter(string => !HARMLESS.has(string));
}

const compressed = Error("compressed debug information cannot be searched for paths of this machine");

/** Throws when a section of `d`, an ELF or Mach-O file, is compressed: by its flag (SHF_COMPRESSED), or by its name in the older form. */
function checkSections(d) {
  if (d.length < 64) return;
  if (d.readUInt32LE(0) === 0xfeedfacf && d.subarray(32, 32 + d.readUInt32LE(20)).includes("__zdebug_")) throw compressed; // in the load commands
  if (d.readUInt32BE(0) !== 0x7f454c46) return;
  const at = Number(d.readBigUInt64LE(0x28)), size = d.readUInt16LE(0x3a);
  if (at === 0) return;
  // With 65280 sections or more the count and the index of the names are in the first one
  const count = d.readUInt16LE(0x3c) || Number(d.readBigUInt64LE(at + 0x20)), last = d.readUInt16LE(0x3e);
  const names = at + (last === 0xffff ? d.readUInt32LE(at + 0x28) : last) * size, text = Number(d.readBigUInt64LE(names + 0x18));
  if (d.subarray(text, text + Number(d.readBigUInt64LE(names + 0x20))).includes(".zdebug_")) throw compressed;
  for (let i = 0; i < count; i++) if (d.readBigUInt64LE(at + i * size + 8) & 0x800n) throw compressed;
}

/**
 * All that a search of `data`, the file `path` of the release, has to read: the bytes, and the text of the bitcode in the members of an
 * archive, which packs its names into bits. Refuses what it cannot read.
 */
export function readable(path, data) {
  const parts = [data], objects = path.endsWith(".a") ? archiveMembers(data).map(m => Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength)) : [data];
  for (const object of objects) {
    if (object.length > 4 && (object.readUInt32BE(0) === 0x4243c0de || object.readUInt32LE(0) === 0x0b17c0de)) throw Error("bitcode outside an object");
    checkSections(object);
    const code = path.endsWith(".a") ? bitcode(object) : undefined;
    if (code?.length) parts.push(execFileSync("llvm-dis", ["-o", "-", "-"], { input: code, maxBuffer: 1 << 30 }));
  }
  return parts;
}

/** The libraries that a Linux system with glibc has, whatever else it lacks. */
export const SYSTEM_LIBRARIES = ["libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libutil.so.1", "ld-linux-aarch64.so.1", "ld-linux-x86-64.so.2"];
