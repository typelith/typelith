// Test support: assembles ar archives and minimal ELF64 / Mach-O 64 object files by hand (sections only, enough for src/driver/toolchain/archive.ts to read the manifest section).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const enc = (s) => new TextEncoder().encode(s);

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Minimal little-endian ELF64 object file: section 0 (null), .shstrtab, the given sections. */
export function elf(sections) {
  const names = ["", ".shstrtab", ...sections.map((s) => s.name)];
  const strtab = enc(names.map((n) => `${n}\0`).join(""));
  const nameOff = (i) => names.slice(0, i).reduce((n, s) => n + s.length + 1, 0);
  const header = new Uint8Array(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  let at = 64;
  const datas = [strtab, ...sections.map((s) => s.data)];
  const offs = datas.map((d) => {
    const o = at;
    at += d.length;
    return o;
  });
  const shoff = at;
  const dv = new DataView(header.buffer);
  dv.setBigUint64(0x28, BigInt(shoff), true);
  dv.setUint16(0x3a, 64, true);
  dv.setUint16(0x3c, names.length, true);
  dv.setUint16(0x3e, 1, true);
  const sh = new Uint8Array(64 * names.length);
  const sdv = new DataView(sh.buffer);
  for (let i = 1; i < names.length; i++) {
    sdv.setUint32(i * 64, nameOff(i), true);
    sdv.setBigUint64(i * 64 + 0x18, BigInt(offs[i - 1]), true);
    sdv.setBigUint64(i * 64 + 0x20, BigInt(datas[i - 1].length), true);
  }
  return concat([header, ...datas, sh]);
}

/** Minimal Mach-O 64: one LC_SEGMENT_64 with the given sections. With build (`{ platform, minos }`) it is an arm64 MH_OBJECT with an extra
 * LC_BUILD_VERSION (verifyDarwinObject's member check of Darwin targets needs it). */
export function macho(sections, build) {
  const cmdsize = 72 + 80 * sections.length;
  const extra = build ? 24 : 0;
  const head = new Uint8Array(32 + cmdsize + extra);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, 0xfeedfacf, true);
  dv.setUint32(16, build ? 2 : 1, true);
  if (build) {
    dv.setUint32(4, 0x0100000c, true);
    dv.setUint32(12, 1, true);
    dv.setUint32(20, cmdsize + extra, true);
    dv.setUint32(32 + cmdsize, 0x32, true);
    dv.setUint32(32 + cmdsize + 4, 24, true);
    dv.setUint32(32 + cmdsize + 8, build.platform, true);
    dv.setUint32(32 + cmdsize + 12, build.minos, true);
  }
  dv.setUint32(32, 0x19, true);
  dv.setUint32(36, cmdsize, true);
  dv.setUint32(32 + 64, sections.length, true);
  let at = head.length;
  sections.forEach((s, k) => {
    const o = 32 + 72 + k * 80;
    head.set(enc(s.sect), o);
    head.set(enc(s.seg), o + 16);
    dv.setBigUint64(o + 40, BigInt(s.data.length), true);
    dv.setUint32(o + 48, at, true);
    at += s.data.length;
  });
  return concat([head, ...sections.map((s) => s.data)]);
}

/** ar archive (GNU style name `name/`; bsdName for the BSD long name `#1/n`). */
export function ar(members) {
  const parts = [enc("!<arch>\n")];
  for (const m of members) {
    let data = m.data;
    let name = `${m.name}/`;
    if (m.bsd) {
      name = `#1/${m.name.length}`;
      data = concat([enc(m.name), data]);
    }
    const h = `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"644".padEnd(8)}${String(data.length).padEnd(10)}\`\n`;
    parts.push(enc(h), data);
    if (data.length % 2 === 1) parts.push(enc("\n"));
  }
  return concat(parts);
}

/** An object that defines what rustc's allocator shim does, and one that nobody has listed. */
export function packageObjects(dir) {
  const compile = (name, code) => execFileSync("clang", ["-x", "c", "-c", "-", "-o", join(dir, name)], { input: code });
  compile("shim.o", "void _RNvCs1_7___rustc35___rust_no_alloc_shim_is_unstable_v2(void) {}");
  compile("other.o", "void other(void) {}");
  return ["shim.o", "other.o"].map(name => ({ name, data: readFileSync(join(dir, name)) }));
}
