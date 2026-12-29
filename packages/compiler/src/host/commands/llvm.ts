import { client } from "./registry.ts";
import { platformOf, type Member, type SourceIO } from "./source.ts";

// LLVM is not part of a toolchain release: release.json names packages of conda-forge, and whoever needs it gets them from there. A
// .conda file is a zip of stored members, of which pkg-*.tar.zst holds the files. No script of a package is run.

/** Which files of a package are wanted, and where they go. A source that ends in "/" is a tree. */
export type Take = Readonly<Record<string, string>>;
export interface LlvmFile {
  readonly platform: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  /** "llvm": to compile and link with. "llvm-dev": to build lith. */
  readonly group: string;
  readonly take: Take;
}
/** tools/build/llvm.json, and `llvm` of release.json. */
export interface LlvmSource { readonly version: string; readonly files: readonly LlvmFile[] }

interface Entry { readonly data?: Uint8Array; readonly link?: string; readonly executable: boolean }

const decoder = new TextDecoder();

/** The path `path` relative to the directory `from`, without "." and "..". A path that leaves the root is refused. */
function inside(path: string, from: string): string {
  if (path.startsWith("/") || /[\\:\0]/.test(path)) throw Error("Invalid path in a package: " + path);
  const parts = from === "" ? [] : from.split("/");
  for (const part of path.split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) throw Error("A path in a package leaves it: " + path);
    } else if (part !== "" && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** The files and symbolic links of a POSIX tar, whose long names are in pax headers. */
function entries(tar: Uint8Array): Map<string, Entry> {
  const found = new Map<string, Entry>();
  let extended = new Map<string, string>();
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const header = tar.subarray(at, at + 512);
    const field = (from: number, length: number) => decoder.decode(header.subarray(from, from + length)).split("\0")[0]!;
    const size = parseInt(field(124, 12).trim(), 8), type = String.fromCharCode(header[156]! || 48);
    at += 512;
    if (!(size >= 0) || at + size > tar.length) throw Error("Damaged tar in a package");
    const data = tar.subarray(at, at + size);
    at += Math.ceil(size / 512) * 512;
    if (type === "x") {
      // Records "<length> <key>=<value>\n", the length being of the whole record
      for (let i = 0; i < data.length;) {
        const space = data.indexOf(32, i), length = Number(decoder.decode(data.subarray(i, space)));
        if (space < 0 || !(length > 0)) throw Error("Damaged tar in a package");
        const record = decoder.decode(data.subarray(space + 1, i + length - 1)), equals = record.indexOf("=");
        extended.set(record.slice(0, equals), record.slice(equals + 1));
        i += length;
      }
      continue;
    }
    const path = inside(extended.get("path") ?? [field(345, 155), field(0, 100)].filter(Boolean).join("/"), "");
    const link = extended.get("linkpath") ?? field(157, 100);
    extended = new Map();
    const executable = (parseInt(field(100, 8), 8) & 0o111) !== 0;
    if (type === "0") found.set(path, { data, executable });
    else if (type === "2") found.set(path, { link: inside(link, path.split("/").slice(0, -1).join("/")), executable });
    else if (type !== "5") throw Error("Unexpected member in a package: " + path);
  }
  return found;
}

/** The size or offset at `field` of the central directory entry at `at`: in the zip64 extra field of the entry when it says 0xffffffff. */
function wide(view: DataView, at: number, field: 20 | 42): number {
  const said = view.getUint32(at + field, true);
  if (said !== 0xffffffff) return said;
  let extra = at + 46 + view.getUint16(at + 28, true);
  const end = extra + view.getUint16(at + 30, true);
  while (extra < end && view.getUint16(extra, true) !== 1) extra += 4 + view.getUint16(extra + 2, true);
  if (extra >= end) throw Error("Damaged .conda file: no zip64 field");
  // Eight bytes each for those of the unpacked size, the packed size and the offset that do not fit, in this order
  const before = (view.getUint32(at + 24, true) === 0xffffffff ? 1 : 0) + (field === 42 && view.getUint32(at + 20, true) === 0xffffffff ? 1 : 0);
  return Number(view.getBigUint64(extra + 4 + 8 * before, true));
}

/** The files of the .conda file `zip`. */
function condaFiles(io: SourceIO, zip: Uint8Array): Map<string, Entry> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const short = (at: number) => view.getUint16(at, true), long = (at: number) => view.getUint32(at, true);
  let end = zip.length - 22;
  while (end >= 0 && long(end) !== 0x06054b50) end--;
  if (end < 0) throw Error("Not a .conda file");
  let at = long(end + 16);
  for (let i = 0; i < short(end + 10); i++) {
    const name = decoder.decode(zip.subarray(at + 46, at + 46 + short(at + 28)));
    if (name.startsWith("pkg-") && name.endsWith(".tar.zst")) {
      if (short(at + 10) !== 0) throw Error("Compressed member of a .conda file: " + name);
      const local = wide(view, at, 42), start = local + 30 + short(local + 26) + short(local + 28), size = wide(view, at, 20);
      if (start + size > zip.length) throw Error("Truncated .conda file");
      return entries(io.decompress(zip.subarray(start, start + size)));
    }
    at += 46 + short(at + 28) + short(at + 30) + short(at + 32);
  }
  throw Error("No files in a .conda file");
}

/** The regular file that `path` names, through links; undefined if it is in another package. */
function resolved(files: Map<string, Entry>, path: string): Entry | undefined {
  let entry = files.get(path);
  for (let hops = 0; entry?.link !== undefined; hops++) {
    if (hops === 16) throw Error("Links in a circle: " + path);
    entry = files.get(entry.link);
  }
  return entry;
}

/** The members of one package: what `take` wants of `files`, at its place in the result. */
function taken(files: Map<string, Entry>, take: Take, url: string): [string, Member][] {
  return Object.keys(take).flatMap((from): [string, Member][] => {
    const to = take[from]!;
    const tree = from.endsWith("/");
    // A tree may link into a package that is not taken, as the headers of clang do to OpenMP's
    const paths = tree ? [...files.keys()].filter(path => path.startsWith(from) && resolved(files, path)) : [from]; // detour-ok: the members below a directory of the list
    if (!paths.length || !resolved(files, paths[0]!)) throw Error(url + " has no " + from);
    return paths.map(path => {
      const { data, executable } = resolved(files, path)!;
      return [inside(tree ? to + path.slice(from.length) : to, ""), { data: data!, executable }];
    });
  });
}

/**
 * The files of `group` for `target`, at their paths in a toolchain prefix: regular files, each package checked by size and hash before
 * it is read. `from`: a directory that has the packages under their names, for a machine without a network.
 */
export async function llvmMembers(io: SourceIO, llvm: LlvmSource, target: string, group: "llvm" | "llvm-dev",
  from?: string): Promise<Map<string, Member>> {
  const { os, architecture } = platformOf(target);
  const wanted = llvm.files.filter(file => file.platform === os + "/" + architecture && file.group === group);
  if (!wanted.length) throw Error(`No LLVM ${llvm.version} for ${target}; point LITH_LLVM at the bin directory of one`);
  const local = (url: string) => from + "/" + url.slice(url.lastIndexOf("/") + 1);
  // All that is missing is said at once: whoever brings the files over wants one list
  const missing = from === undefined ? [] : wanted.filter(file => { try { io.read(local(file.url)); return false; } catch { return true; } });
  if (missing.length) throw Error(`${from} lacks these packages of LLVM ${llvm.version}:\n${missing.map(file => file.url).join("\n")}`);
  const members = new Map<string, Member>();
  for (const file of wanted) {
    const bytes = from === undefined ? await client().download(file.url) : io.read(local(file.url));
    if (bytes.length !== file.size || io.digest(bytes) !== file.sha256) throw Error("digest or length mismatch " + file.url);
    for (const [path, member] of taken(condaFiles(io, bytes), file.take, file.url)) {
      if (members.has(path)) throw Error("Two packages have " + path);
      members.set(path, member);
    }
  }
  return members;
}
