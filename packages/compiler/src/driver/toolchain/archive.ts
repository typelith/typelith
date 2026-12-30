// @typelith/compiler/driver: reads the manifest of a static library. It walks the archive by standard `ar` member headers and takes rows only from
// the manifest section of object members: Mach-O `__LITH,__manifest` (debug attribute), ELF `.lith_manifest` (SHF_EXCLUDE), COFF .lith_m, written by the global_asm of lith-macros / lith-abi.
// It does not search the whole .a byte stream for substrings: a self-hosted compiler has its own code and read-only string pool (with literals like `{"k":"…`) in the archive.

import { manifestSection, targetDescription, type ObjectFormat } from "./toolchain.ts";
import { variantKeys, type ShardFlavor, type Flavors } from "./cas/slots.ts";
import type { TargetSpec } from "../packaging/mobile.ts";
import type { DriverHost } from "../host.ts";
import type { NativeLibrary } from "./native-library.ts";

export const SHARDS_STAMP = "shards.stamp.json";
export function archiveStampPath(archive: string): string { return archive + ".stamp.json"; }

/** What a stamp says: the sources of the archive and, for one built against a Linux sysroot, its glibc. */
export function readStamp(host: DriverHost, path: string): { sources: string; glibc?: string } | undefined {
  try {
    const bytes = host.readFileIfExists(path);
    if (bytes === undefined) return undefined;
    const stamp = JSON.parse(new TextDecoder().decode(bytes)) as { sources?: unknown; glibc?: unknown } | null;
    const sources = stamp?.sources, glibc = stamp?.glibc;
    if (typeof sources !== "string" || !/^[0-9a-f]{64}$/.test(sources)) throw new Error("invalid sources hash");
    if (glibc !== undefined && typeof glibc !== "string") throw new Error("invalid glibc");
    return { sources, ...(glibc === undefined ? {} : { glibc }) };
  } catch (e) {
    throw new Error(`${path}: cannot read stamp (${e instanceof Error ? e.message : String(e)})`);
  }
}

function u32(d: Uint8Array, at: number): number {
  if (at < 0 || at + 4 > d.length) throw new Error(`truncated static library: read of u32 @${at} passes ${d.length} bytes`);
  return d[at]! + d[at + 1]! * 0x100 + d[at + 2]! * 0x10000 + d[at + 3]! * 0x1000000;
}
function u64(d: Uint8Array, at: number): number {
  return u32(d, at) + u32(d, at + 4) * 0x100000000;
}
function u16(d: Uint8Array, at: number): number {
  if (at < 0 || at + 2 > d.length) throw new Error(`truncated static library: read of u16 @${at} passes ${d.length} bytes`);
  return d[at]! + d[at + 1]! * 0x100;
}
function ascii(d: Uint8Array, from: number, to: number): string {
  let s = "";
  for (let i = from; i < to && i < d.length && d[i] !== 0; i++) s += String.fromCharCode(d[i]!);
  return s;
}

/** `ascii(d, from, to) === name` without building the string (section names are compared for every section of every member). */
function asciiIs(d: Uint8Array, from: number, to: number, name: string): boolean {
  const end = from + name.length;
  if (from < 0 || end > to || end > d.length) return false;
  for (let k = 0; k < name.length; k++) if (d[from + k] !== name.charCodeAt(k)) return false;
  return end === to || end === d.length || d[end] === 0;
}

export interface ArchiveMember {
  readonly name: string;
  /** Member data (without the member header and the BSD long name). */
  readonly data: Uint8Array;
}

/** Members of an ar archive (BSD: a `#1/<n>` name precedes the data; GNU: `/<offset>` indexes the long name table `//`; the `/` and `__.SYMDEF*` symbol tables are listed as usual). */
export function archiveMembers(d: Uint8Array): ArchiveMember[] {
  if (ascii(d, 0, 8) !== "!<arch>\n") throw new Error("not an ar archive (missing the \"!<arch>\\n\" magic)");
  const out: ArchiveMember[] = [];
  let longNames: { at: number; end: number } | undefined;
  let at = 8;
  while (at < d.length) {
    if (at + 60 > d.length) throw new Error(`ar member header truncated @${at}`);
    if (d[at + 58] !== 0x60 || d[at + 59] !== 0x0a) throw new Error(`the terminator of the ar member header @${at} is not "\`\\n"`);
    const rawName = ascii(d, at, at + 16).trimEnd();
    const size = Number(ascii(d, at + 48, at + 58).trim());
    if (!Number.isSafeInteger(size) || size < 0 || at + 60 + size > d.length) throw new Error(`ar member @${at} has a bad size ${size}`);
    let start = at + 60;
    let len = size;
    let name = rawName;
    if (rawName.startsWith("#1/")) {
      const n = Number(rawName.slice(3));
      if (!Number.isSafeInteger(n) || n < 0 || n > size) throw new Error(`ar member @${at} has a bad BSD long name length ${rawName}`);
      name = ascii(d, start, start + n);
      start += n;
      len -= n;
    } else if (rawName === "//") {
      longNames = { at: start, end: start + size };
    } else if (rawName.startsWith("/") && rawName.length > 1 && /^\/\d+$/.test(rawName)) {
      if (longNames === undefined) throw new Error(`ar member @${at} refers to the long name table, but there is no // member`);
      let end = longNames.at + Number(rawName.slice(1));
      const from = end;
      while (end < longNames.end && d[end] !== 0x0a) end++;
      name = ascii(d, from, end);
      if (name.endsWith("/")) name = name.slice(0, -1);
    } else if (name.endsWith("/") && name !== "/") {
      name = name.slice(0, -1);
    }
    out.push({ name, data: d.subarray(start, start + len) });
    at += 60 + size + (size % 2);
  }
  return out;
}

// ANON_OBJECT_HEADER_BIGOBJ shares its first four bytes with short import
// records. Only the BigObj class ID identifies a 56-byte section header base.
function bigObject(d: Uint8Array): boolean {
  return d.length >= 56 && u32(d, 0) === 0xffff0000 && u16(d, 4) >= 2
    && u32(d, 12) === 0xd1baa1c7 && u32(d, 16) === 0x4ba9baee
    && u32(d, 20) === 0xf6fa20af && u32(d, 24) === 0xb8dca46a;
}


/** Object file format: Mach-O 64 / ELF 32, 64 (little-endian) / COFF AMD64, ARM64; anything else (symbol table, rmeta, bitcode) gives undefined. */
function objectFormat(d: Uint8Array): ObjectFormat | undefined {
  if (d.length >= 4 && u32(d, 0) === 0xfeedfacf) return "macho";
  if (d.length >= 5 && d[0] === 0x7f && ascii(d, 1, 4) === "ELF") {
    if ((d[4] !== 1 && d[4] !== 2) || d[5] !== 1) throw new Error("only 32-bit or 64-bit little-endian ELF is supported");
    return "elf";
  }
  if (d.length >= 2) {
    const machine = u16(d, bigObject(d) ? 6 : 0);
    if (machine === 0x8664 || machine === 0xaa64) return "coff";
  }
  return undefined;
}

/** Only these ar metadata members can be skipped by a Darwin archive audit. */
export function archiveIndex(member: ArchiveMember): boolean {
  switch (member.name) {
    case "/": case "//": case "/SYM64": case "/SYM64/": case "__.SYMDEF": case "__.SYMDEF SORTED":
    case "__.SYMDEF_64": case "__.SYMDEF_64 SORTED": return true;
    default: return false;
  }
}

/** arm64 alone cannot distinguish iOS from its simulator. Accept older SDK
 * runtime objects, but never an object requiring a newer deployment target. */
export function verifyDarwinObject(d: Uint8Array, file: string, target: TargetSpec,
  source: "archive" | "object" | "linked" = "object"): void {
  const linked = source === "linked";
  if (objectFormat(d) !== "macho" || u32(d, 4) !== 0x0100000c) throw new Error(file + ": expected arm64 Mach-O");
  const kind = linked ? (target.entryPolicy === "library" ? 6 : 2) : 1;
  if (u32(d, 12) !== kind) throw new Error(file + ": wrong Mach-O file type");
  let found = false;
  for (const { at, size, cmd } of machOView(d, file)) {
    // Rust ships pre-iOS 12 std objects using LC_VERSION_MIN_IPHONEOS.
    // Only device arm64 existed then. Never accept these in simulator,
    // freshly emitted objects, or linked binaries.
    if (cmd === 0x25) {
      if (target.platformId !== 2) throw new Error(file + ": legacy iPhoneOS platform mismatch");
      const version = u32(d, at + 8);
      if (source !== "archive" || found || size !== 16 || version < 0x70000 || version >= 0xc0000) {
        throw new Error(file + ": invalid legacy version, expected LC_BUILD_VERSION");
      }
      found = true;
    }
    if (cmd === 0x32) {
      if (found || size < 24) throw new Error(file + ": malformed LC_BUILD_VERSION");
      const platform = u32(d, at + 8);
      if (platform !== target.platformId) throw new Error(file + ": platform " + platform + " incompatible with " + target.rustTriple);
      const version = target.deploymentTarget.split(".");
      const required = Number(version[0]) * 65536 + Number(version[1]) * 256;
      const min = u32(d, at + 12);
      if (min > required || (linked && min !== required)) throw new Error(file + ": incompatible deployment target for " + target.llvmTriple);
      found = true;
    }
  }
  if (!found) throw new Error(file + ": missing or invalid LC_BUILD_VERSION");
}

function slice(d: Uint8Array, off: number, size: number, what: string): Uint8Array {
  if (off < 0 || size < 0 || off + size > d.length) throw new Error(`${what} passes the end of the object file (@${off} + ${size} > ${d.length})`);
  return d.subarray(off, off + size);
}

function machOView(d: Uint8Array, file?: string) {
  const end = file === undefined ? d.length : 32 + u32(d, 20);
  if (end > d.length) throw new Error(file + ": truncated Mach-O header");
  const commands: { at: number; cmd: number; size: number }[] = [];
  let at = 32;
  for (let i = 0; i < u32(d, 16); i++) {
    const size = u32(d, at + 4);
    if (size < 8 || at + size > end) throw new Error(file + ": malformed Mach-O command");
    commands.push({ at, cmd: u32(d, at), size });
    at += size;
  }
  if (file !== undefined && at !== end) throw new Error(file + ": missing or invalid LC_BUILD_VERSION");
  return commands;
}

function coffView(d: Uint8Array) {
  if (d.length < 20) throw new Error("truncated COFF file header");
  const big = bigObject(d);
  const start = big ? 56 : 20 + u16(d, 16);
  const end = start + 40 * (big ? u32(d, 44) : u16(d, 2));
  if (end > d.length) throw new Error("truncated COFF section table");
  return { start, end, big, symoff: u32(d, big ? 48 : 8), nsyms: u32(d, big ? 52 : 12), entry: big ? 20 : 18 };
}

/** Both consumers must resolve extended numbering before walking the section table. */
function elfView(d: Uint8Array) {
  const elf32 = d[4] === 1;
  const start = elf32 ? u32(d, 32) : u64(d, 40);
  const fields = elf32 ? 46 : 58;
  const stride = u16(d, fields);
  const sh = (i: number): number => start + i * stride;
  const offset = (i: number): number => elf32 ? u32(d, sh(i) + 16) : u64(d, sh(i) + 24);
  const size = (i: number): number => elf32 ? u32(d, sh(i) + 20) : u64(d, sh(i) + 32);
  const link = (i: number): number => u32(d, sh(i) + (elf32 ? 24 : 40));
  const invalid = () => new Error("ELF section table is truncated or an index is out of bounds");
  if (start === 0 && u16(d, fields + 2) === 0) return undefined;
  if (!start || stride < (elf32 ? 40 : 64) || sh(1) > d.length) throw invalid();
  const shnum = u16(d, fields + 2) || size(0);
  const index = u16(d, fields + 4);
  const shstrndx = index === 0xffff ? link(0) : index;
  if (shstrndx >= shnum || sh(shnum) > d.length) throw invalid();
  return { elf32, sh, offset, size, link, shnum, shstrndx };
}

/** The section named segment,section of an object file (ELF / COFF use only section); undefined if absent. */
export function objectSection(d: Uint8Array, segment: string, section: string): Uint8Array | undefined {
  const format = objectFormat(d);
  if (format === "macho") {
    for (const { at, cmd } of machOView(d)) {
      if (cmd === 0x19) {
        const nsects = u32(d, at + 64);
        for (let k = 0; k < nsects; k++) {
          const s = at + 72 + k * 80;
          if (asciiIs(d, s, s + 16, section) && asciiIs(d, s + 16, s + 32, segment)) {
            return slice(d, u32(d, s + 48), u64(d, s + 40), `Mach-O section ${segment},${section}`);
          }
        }
      }
    }
    return undefined;
  }
  if (format === "coff") {
    // Standard IMAGE_FILE_HEADER and IMAGE_SECTION_HEADER. Both names
    // fit in the eight-byte name field, so no symbol string table is needed.
    const { start, end } = coffView(d);
    for (let at = start; at < end; at += 40) {
      if (!asciiIs(d, at, at + 8, section)) continue;
      const size = u32(d, at + 16);
      const off = u32(d, at + 20);
      if (size > 0 && off < end) throw new Error(`COFF section ${section} overlaps the file header or section table`);
      return slice(d, off, size, `COFF section ${section}`);
    }
  }
  if (format === "elf") {
    const view = elfView(d);
    if (!view?.shstrndx) return undefined;
    const { sh, offset, size, shstrndx, shnum } = view;
    const names = slice(d, offset(shstrndx), size(shstrndx), "ELF section name table");
    for (let i = 0; i < shnum; i++) {
      const nameOff = u32(d, sh(i));
      if (asciiIs(names, nameOff, names.length, section)) {
        return slice(d, offset(i), size(i), `ELF section ${section}`);
      }
    }
    return undefined;
  }
  return undefined;
}

/** Global symbols of one object, as a static linker sees them: `defined` can satisfy a reference and pull the member out of an
 * archive; `undefined` are the strong references the object needs resolved (weak references never extract a member).
 * One reader for the shard builder (tools/build/liblith-cas.mjs) and the driver's link closure (prefix.ts linkShards). */
export interface ObjectSymbols {
  readonly defined: string[];
  readonly undefined: string[];
}

function cstring(d: Uint8Array, at: number, end: number, what: string): string {
  if (at < 0 || at >= end) throw new Error(`name of ${what} @${at} passes the string table`);
  let stop = at;
  while (stop < end && d[stop] !== 0) stop++;
  return new TextDecoder().decode(d.subarray(at, stop));
}

/** A global symbol in the symbol table of an object. `nameAt` is where the entry holds the offset of its name in the string table; a COFF name
 * of up to eight bytes is in the entry itself. A weak reference takes a definition that is there, but never extracts a member. */
interface SymbolEntry {
  readonly name: string;
  readonly nameAt: number;
  readonly kind: "defined" | "undefined" | "weak";
}

function visitSymbols(d: Uint8Array, visit: (symbol: SymbolEntry) => void): void {
  const format = objectFormat(d);
  if (format === "elf") {
    const view = elfView(d);
    if (!view) return;
    const { elf32, sh, shnum, offset, link } = view;
    for (let i = 1; i < shnum; i++) {
      if (u32(d, sh(i) + 4) !== 2) continue; // SHT_SYMTAB
      const off = offset(i), size = view.size(i), width = elf32 ? 16 : 24;
      const entsize = (elf32 ? u32(d, sh(i) + 36) : u64(d, sh(i) + 56)) || width;
      if (entsize < width || size % entsize || link(i) >= shnum) throw new Error("ELF symbol table out of bounds");
      slice(d, off, size, "ELF symbol table");
      const strOff = offset(link(i)), strEnd = strOff + view.size(link(i));
      slice(d, strOff, strEnd - strOff, "ELF symbol string table");
      for (let at = off + entsize; at < off + size; at += entsize) {
        const info = d[at + (elf32 ? 12 : 4)]!, bind = info >> 4, type = info & 0xf;
        // GLOBAL, WEAK, GNU_UNIQUE; sections and files never resolve references.
        if ((bind !== 1 && bind !== 2 && bind !== 10) || type === 3 || type === 4) continue;
        visit({ name: cstring(d, strOff + u32(d, at), strEnd, "ELF symbol"), nameAt: at,
          kind: u16(d, at + (elf32 ? 14 : 6)) !== 0 ? "defined" : bind === 2 ? "weak" : "undefined" });
      }
    }
  } else if (format === "macho") {
    for (const { at, cmd } of machOView(d)) {
      if (cmd === 0x2) { // LC_SYMTAB
        const symoff = u32(d, at + 8), nsyms = u32(d, at + 12), stroff = u32(d, at + 16), strEnd = stroff + u32(d, at + 20);
        slice(d, symoff, nsyms * 16, "Mach-O symbol table");
        slice(d, stroff, strEnd - stroff, "Mach-O symbol string table");
        for (let k = 0; k < nsyms; k++) {
          const s = symoff + k * 16, type = d[s + 4]!;
          if ((type & 0xe0) !== 0 || (type & 0x01) === 0) continue; // N_STAB, not N_EXT
          // N_UNDF with a value is a common definition; 0x40 is N_WEAK_REF
          visit({ name: cstring(d, stroff + u32(d, s), strEnd, "Mach-O symbol"), nameAt: s,
            kind: (type & 0x0e) !== 0 || u64(d, s + 8) !== 0 ? "defined" : (u16(d, s + 6) & 0x40) !== 0 ? "weak" : "undefined" });
        }
      }
    }
  } else if (format === "coff") {
    const { big, symoff, nsyms, entry } = coffView(d);
    const strOff = symoff + nsyms * entry;
    slice(d, symoff, nsyms * entry, "COFF symbol table");
    const strEnd = strOff + (nsyms > 0 || symoff > 0 ? u32(d, strOff) : 0);
    for (let k = 0; k < nsyms; k++) {
      const s = symoff + k * entry;
      const section = big ? u32(d, s + 12) | 0 : (u16(d, s + 12) << 16) >> 16;
      const storage = d[s + (big ? 18 : 16)]!, aux = d[s + (big ? 19 : 17)]!;
      if (storage === 2 || storage === 105) { // IMAGE_SYM_CLASS_EXTERNAL, WEAK_EXTERNAL
        visit({ name: u32(d, s) === 0 ? cstring(d, strOff + u32(d, s + 4), strEnd, "COFF symbol") : ascii(d, s, s + 8), nameAt: s,
          kind: storage === 105 ? "weak" : section !== 0 || u32(d, s + 8) !== 0 ? "defined" : "undefined" });
      }
      k += aux;
    }
  }
}

export function objectSymbols(d: Uint8Array): ObjectSymbols {
  const defined: string[] = [];
  const undefined_: string[] = [];
  visitSymbols(d, ({ name, kind }) => {
    if (kind === "defined") defined.push(name);
    else if (kind === "undefined") undefined_.push(name);
  });
  return { defined, undefined: undefined_ };
}

/** The object with other names for some of its global symbols, defined and referenced ones alike. The new names go behind a copy of the string
 * table at the end of the file: names of sections and of other symbols may be in the old one, and names in it share their ends. */
export function renameSymbols(d: Uint8Array, rename: (name: string) => string | undefined): Uint8Array {
  const encoder = new TextEncoder();
  const numbers = new Map<string, number>();
  const names: Uint8Array[] = [];
  const changes: [number, number][] = [];
  let added = 0;
  visitSymbols(d, ({ name, nameAt }) => {
    const next = rename(name);
    if (next === undefined) return;
    let at = numbers.get(next);
    if (at === undefined) {
      at = added;
      numbers.set(next, at);
      const bytes = encoder.encode(next);
      names.push(bytes);
      added += bytes.length + 1;
    }
    changes.push([nameAt, at]);
  });
  if (changes.length === 0) return d;
  const format = objectFormat(d);
  const start = (d.length + 7) & ~7;
  /** `[from, from + size)` moves to `start`; `head` of it are not strings. */
  const moved = (from: number, size: number, head: number): DataView => {
    const out = new Uint8Array(start + size + added);
    out.set(d);
    out.set(slice(d, from, size, "string table"), start);
    let end = start + size;
    for (const bytes of names) {
      out.set(bytes, end);
      end += bytes.length + 1;
    }
    const view = new DataView(out.buffer);
    for (const [at, name] of changes) {
      if (head === 0) view.setUint32(at, size + name, true);
      else {
        view.setUint32(start + at - from, 0, true);
        view.setUint32(start + at - from + 4, size - head + name, true);
      }
    }
    return view;
  };
  let view: DataView;
  if (format === "elf") {
    const elf = elfView(d)!;
    const tables: number[] = [];
    for (let i = 1; i < elf.shnum; i++) if (u32(d, elf.sh(i) + 4) === 2) tables.push(elf.link(i));
    if (tables.length !== 1) throw new Error("ELF object with " + tables.length + " symbol tables");
    const strings = tables[0]!, size = elf.size(strings), header = elf.sh(strings);
    view = moved(elf.offset(strings), size, 0);
    if (elf.elf32) {
      view.setUint32(header + 16, start, true);
      view.setUint32(header + 20, size + added, true);
    } else {
      view.setUint32(header + 24, start, true);
      view.setUint32(header + 28, 0, true);
      view.setUint32(header + 32, size + added, true);
      view.setUint32(header + 36, 0, true);
    }
  } else if (format === "macho") {
    const tables = machOView(d).filter(c => c.cmd === 0x2);
    if (tables.length !== 1) throw new Error("Mach-O object with " + tables.length + " symbol tables");
    const at = tables[0]!.at, size = u32(d, at + 20);
    view = moved(u32(d, at + 16), size, 0);
    view.setUint32(at + 16, start, true);
    view.setUint32(at + 20, size + added, true);
  } else {
    // The strings follow the symbols, and no field says where: both move
    const { big, symoff, nsyms, entry } = coffView(d);
    const head = nsyms * entry, size = u32(d, symoff + head);
    view = moved(symoff, head + size, head);
    view.setUint32(big ? 48 : 8, start, true);
    view.setUint32(start + head, size + added, true);
  }
  return new Uint8Array(view.buffer);
}

/** Manifest row: one JSON object per line, classified by `k`. */
export interface ManifestRow {
  readonly k: string;
  readonly [field: string]: unknown;
}

/**
 * Manifest rows of all object members of an archive (deduplicated, sorted by source text). A bad row (not a JSON object with a string `k`) is an error that names the member.
 */
export interface InlineMember extends ArchiveMember {
  readonly symbols: readonly string[];
}

// Only exact ar metadata member names are reserved. Their counts can start
// with a COFF machine number, and ordinary objects can share their prefixes.
export function archiveManifest(archive: Uint8Array, file: string, inline?: InlineMember[], target?: TargetSpec): ManifestRow[] {
  return scanArchiveManifest(archive, file, inline, target).rows;
}

export function memberManifest(members: readonly ArchiveMember[], file: string, inline?: InlineMember[], target?: TargetSpec): ManifestRow[] {
  return scanMembers(members, file, inline, target).rows;
}

export function scanArchiveManifest(archive: Uint8Array, file: string, inline?: InlineMember[], target?: TargetSpec): {
  rows: ManifestRow[]; pointerWidth: 32 | 64 | undefined;
} {
  return scanMembers(archiveMembers(archive), file, inline, target);
}

// Only members with a manifest participate in the width check. Check each
// member before folding its duplicate JSON rows.
function scanMembers(members: readonly ArchiveMember[], file: string, inline: InlineMember[] | undefined,
  target: TargetSpec | undefined): {
  rows: ManifestRow[]; pointerWidth: 32 | 64 | undefined;
} {
  const lines = new Map<string, ManifestRow>();
  let pointerWidth: 32 | 64 | undefined;
  for (const m of members) {
    if (archiveIndex(m)) continue;
    const format = objectFormat(m.data);
    if (target !== undefined) {
      verifyDarwinObject(m.data, file + "(" + m.name + ")", target, "archive");
    }
    if (format === undefined) continue;
    const sec = objectSection(m.data, format === "macho" ? "__LITH" : "", manifestSection(format));
    if (sec === undefined) continue;
    const width = format === "elf" && m.data[4] === 1 ? 32 : 64;
    if (pointerWidth !== undefined && width !== pointerWidth) throw new Error(`${file}(${m.name}): mixed manifest pointer widths`);
    pointerWidth = width;
    const symbols: string[] = [];
    for (const line of new TextDecoder().decode(sec).split("\n")) {
      if (line === "") continue;
      const known = lines.get(line);
      if (known !== undefined) {
        if (known.k === "inline") symbols.push(known["sym"] as string);
        continue;
      }
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch (e) {
        throw new Error(`manifest row of ${file}(${m.name}) is not JSON: ${line.slice(0, 120)} (${e instanceof Error ? e.message : String(e)})`);
      }
      if (row === null || typeof row !== "object" || typeof (row as { k?: unknown }).k !== "string") {
        throw new Error(`manifest row of ${file}(${m.name}) has no string k: ${line.slice(0, 120)}`);
      }
      const entry = row as ManifestRow;
      if (entry.k === "inline") {
        const symbol = entry["sym"];
        if (typeof symbol !== "string") throw new Error(`${m.name}: inline manifest has no symbol`);
        symbols.push(symbol);
      }
      lines.set(line, entry);
    }
    if (symbols.length > 0) inline?.push({ ...m, symbols });
  }
  return { rows: [...lines.keys()].sort().map((l) => lines.get(l)!), pointerWidth };
}

// Resolve logical slots once, before exposing any declarations. A flavor
// may replace transitive providers as well as the root runtime.
interface Shard {
  readonly path: string;
  readonly sha256: string;
  readonly always: boolean;
  readonly requires: readonly string[];
  readonly provides: readonly string[];
  readonly nativeLibs: readonly string[];
  /** Per-member symbol index (encodeSymbolIndex), the input of the link closure (prefix.ts linkShards). */
  readonly symbols?: string;
}
/** What a program can be linked with: a shard of the toolchain, or an archive of the project. */
interface Linkable extends Shard {
  readonly library?: NativeLibrary;
}
interface Index {
  glibc?: string;
  lithVersion: string;
  schemaVersion: number;
  target: string;
  abiSummaryFile: string;
  shards: Record<string, Shard>;
  flavors: Flavors;
}
export interface ShardIndex {
  glibc?: string | undefined;
  /** Local rebuild command when this invocation needs sysroot-built shards. */
  rebuild?: string;
  version: string;
  dir: string;
  target: string;
  slots: Map<string, Linkable>;
  keys: Map<string, string>;
  descriptors: Record<string, Linkable>;
  flavors: Flavors;
  flavor: ShardFlavor;
  rows: ManifestRow[];
}

/** A shard's symbol index, `shards/<key>.symbols.bin` (one writer and reader for tools/build/liblith-cas.mjs and prefix.ts linkShards).
 * Little-endian u32 words after the magic: string count, string bytes, member count, index count, definition count; the
 * NUL-terminated UTF-8 strings (padded to 4); each string's start offset; per member `[first, definitions, references]` into
 * one index array holding each member's definitions then its references, as string numbers; and every definition as
 * `[string, member]`, sorted by the string's bytes (ties by member), so a reader finds a definition by binary search without
 * decoding the string table. */
const SYMBOL_INDEX_MAGIC = "LITHSYM2";

export interface SymbolIndex {
  readonly members: number;
  /** String `n` (decoded on demand). */
  name(n: number): string;
  /** String numbers of member `m`'s definitions. */
  definitions(m: number): Uint32Array;
  /** String numbers of member `m`'s strong references. */
  references(m: number): Uint32Array;
  /** The first member (in member order) defining the symbol whose UTF-8 bytes are `symbol`, or -1. */
  find(symbol: Uint8Array): number;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

export function encodeSymbolIndex(members: readonly ObjectSymbols[]): Uint8Array {
  const numbers = new Map<string, number>();
  const intern = (name: string): number => {
    let n = numbers.get(name);
    if (n === undefined) { n = numbers.size; numbers.set(name, n); }
    return n;
  };
  const table: number[] = [];
  const index: number[] = [];
  const defs: [number, number][] = [];
  members.forEach((m, member) => {
    table.push(index.length, m.defined.length, m.undefined.length);
    for (const name of m.defined) { const n = intern(name); index.push(n); defs.push([n, member]); }
    for (const name of m.undefined) index.push(intern(name));
  });
  const encoder = new TextEncoder();
  const bytes = [...numbers.keys()].map(name => encoder.encode(name));
  defs.sort((a, b) => compareBytes(bytes[a[0]]!, bytes[b[0]]!) || a[1] - b[1]);
  const offsets: number[] = [];
  let length = 0;
  for (const b of bytes) { offsets.push(length); length += b.length + 1; }
  const padded = (length + 3) & ~3;
  const words = [...offsets, ...table, ...index, ...defs.flat()];
  const out = new Uint8Array(8 + 20 + padded + 4 * words.length);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) out[i] = SYMBOL_INDEX_MAGIC.charCodeAt(i);
  [numbers.size, length, members.length, index.length, defs.length].forEach((v, i) => view.setUint32(8 + 4 * i, v, true));
  bytes.forEach((b, n) => out.set(b, 28 + offsets[n]!));
  let at = 28 + padded;
  for (const v of words) { view.setUint32(at, v, true); at += 4; }
  return out;
}

export function decodeSymbolIndex(data: Uint8Array, file: string): SymbolIndex {
  const bad = (why: string): never => { throw new Error("invalid shard symbol index " + file + ": " + why); };
  if (data.length < 28 || !asciiIs(data, 0, 8, SYMBOL_INDEX_MAGIC)) bad("magic");
  const nstrings = u32(data, 8), nbytes = u32(data, 12), nmembers = u32(data, 16), nindex = u32(data, 20), ndefs = u32(data, 24);
  const base = 28 + ((nbytes + 3) & ~3);
  if (base + 4 * (nstrings + 3 * nmembers + nindex + 2 * ndefs) !== data.length) bad("size");
  if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) bad("big-endian host");
  // One aligned copy of the word sections, whatever the read buffer's offset (including pooled Node Buffers).
  const words = new Uint32Array(new Uint8Array(data.subarray(base)).buffer);
  const offsets = words.subarray(0, nstrings);
  const table = words.subarray(nstrings, nstrings + 3 * nmembers);
  const index = words.subarray(nstrings + 3 * nmembers, nstrings + 3 * nmembers + nindex);
  const sorted = words.subarray(nstrings + 3 * nmembers + nindex);
  const text = data.subarray(28, 28 + nbytes);
  const end = (n: number): number => (n + 1 < nstrings ? offsets[n + 1]! : nbytes) - 1;
  for (let n = 0; n < nstrings; n++) if (offsets[n]! > end(n) || end(n) >= nbytes || text[end(n)] !== 0) bad("string " + n);
  for (let m = 0; m < nmembers; m++) if (table[3 * m]! + table[3 * m + 1]! + table[3 * m + 2]! > nindex) bad("member " + m);
  for (const n of index) if (n >= nstrings) bad("string number");
  for (let i = 0; i < ndefs; i++) if (sorted[2 * i]! >= nstrings || sorted[2 * i + 1]! >= nmembers) bad("definition " + i);
  const bytes = (n: number): Uint8Array => text.subarray(offsets[n]!, end(n));
  const decoder = new TextDecoder();
  return {
    members: nmembers,
    name: n => decoder.decode(bytes(n)),
    definitions: m => index.subarray(table[3 * m]!, table[3 * m]! + table[3 * m + 1]!),
    references: m => index.subarray(table[3 * m]! + table[3 * m + 1]!, table[3 * m]! + table[3 * m + 1]! + table[3 * m + 2]!),
    find(symbol) {
      let lo = 0, hi = ndefs;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (compareBytes(bytes(sorted[2 * mid]!), symbol) < 0) lo = mid + 1; else hi = mid;
      }
      return lo < ndefs && compareBytes(bytes(sorted[2 * lo]!), symbol) === 0 ? sorted[2 * lo + 1]! : -1;
    },
  };
}

export function shardIndex(dir: string, target: string, text: string, summary: string, flavor: ShardFlavor): ShardIndex {
  const index = JSON.parse(text) as Index;
  if (index.schemaVersion !== 1 || index.target !== target || index.abiSummaryFile !== "abi-manifest.json")
    throw new Error("invalid toolchain manifest for " + target);
  const variant = index.flavors[flavor];
  if (!variant) throw new Error("missing toolchain flavor " + flavor);
  if (!index.flavors.inspect) throw new Error("missing development shard catalog");
  const extra = variantKeys(index.flavors);
  const slots = new Map<string, Shard>();
  const keys = new Map<string, string>();
  for (const slot of Object.keys(index.shards)) {
    if (extra.has(slot) && !variant.add.includes(slot)) continue;
    const key = variant.replace[slot] ?? slot;
    const desc = index.shards[key];
    if (!desc || !/^[a-z][a-z0-9-]*$/.test(key) || desc.path !== "shards/" + key + ".a" || keys.has(key))
      throw new Error("invalid shard " + key);
    slots.set(slot, desc);
    keys.set(key, slot);
  }
  if (!slots.get("core")?.always || !slots.get("vendor")?.always) throw new Error("missing runtime slots");
  const catalog = JSON.parse(summary) as ManifestRow[];
  const rows = catalog.filter(row => keys.has(row["shard"] as string));
  const expected = targetDescription(target, flavor);
  const features = new Set(rows.filter(r => r.k === "feature").map(r => r["name"]));
  if (features.has("inspect") !== expected.inspect ||
      !features.has("ffi") || !slots.get("core")!.provides.includes("lith:ffi"))
    throw new Error("incompatible " + flavor + " shard capabilities for " + target);
  return { dir, target, slots, keys, glibc: index.glibc, version: index.lithVersion, descriptors: index.shards, flavors: index.flavors, flavor, rows };
}
