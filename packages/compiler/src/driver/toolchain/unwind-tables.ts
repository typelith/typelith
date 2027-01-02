// What the linker would keep of an archive although no function of the program needs it: the exception tables of dropped functions, and debug
// information. The packer of the toolchain and the link of a project's own runtime change the object files for it.
//
// The linker drops a function that nothing calls, but not the exception table that the unwinder reads for it: the record of the function in
// .eh_frame refers to the table and keeps it, unless the section of the table says which section it belongs to (SHF_LINK_ORDER). LLVM says it
// only when it is told of binutils 2.36 or later, and rustc has no way to tell it. So it is said here.
import { archiveMembers, elfView, u16, u32, u64 } from "./archive.ts";

const SHT_RELA = 4, SHT_SYMTAB_SHNDX = 18, SHF_ALLOC = 2, SHF_EXECINSTR = 4, SHF_LINK_ORDER = 0x80, SHF_GROUP = 0x200, SHF_EXCLUDE = 0x80000000;

function set32(d: Uint8Array, at: number, value: number): void {
  for (let i = 0; i < 4; i++) d[at + i] = value >>> (8 * i) & 0xff;
}

function linkObject(d: Uint8Array, excludeDebug: boolean): number {
  // Relocatable, 64-bit, little-endian
  if (d.length < 64 || d[0] !== 0x7f || d[1] !== 0x45 || d[2] !== 0x4c || d[3] !== 0x46 || d[4] !== 2 || d[5] !== 1 || u16(d, 16) !== 1) return 0;
  const view = elfView(d);
  if (!view) return 0;
  const { sh, shnum, shstrndx, offset, size, link } = view;
  const type = (i: number): number => u32(d, sh(i) + 4), info = (i: number): number => u32(d, sh(i) + 44), flags = (i: number): number => u32(d, sh(i) + 8);
  const named = (i: number, name: string, whole: boolean): boolean => {
    const at = offset(shstrndx) + u32(d, sh(i));
    for (let k = 0; k < name.length; k++) if (d[at + k] !== name.charCodeAt(k)) return false;
    return !whole || d[at + name.length] === 0;
  };
  let wide = 0, changed = 0;
  for (let i = 1; i < shnum; i++) {
    if (type(i) === SHT_SYMTAB_SHNDX) wide = i;
    if (excludeDebug && !(flags(i) & (SHF_ALLOC | SHF_EXCLUDE)) && (named(i, ".debug_", false) || named(i, ".rela.debug_", false))) {
      set32(d, sh(i) + 8, flags(i) | SHF_EXCLUDE);
      changed++;
    }
  }
  const sectionOf = (symtab: number, symbol: number): number => {
    const index = u16(d, offset(symtab) + symbol * 24 + 6);
    return index === 0xffff ? u32(d, offset(wide) + symbol * 4) : index;
  };
  /** By section the one function whose records refer to it, or 0 where something else does or several do. */
  const users = new Map<number, number>();
  const use = (section: number, by: number): void => { users.set(section, users.has(section) ? 0 : by); };
  for (let rela = 1; rela < shnum; rela++) {
    if (type(rela) !== SHT_RELA) continue;
    const frame = info(rela), isFrame = named(frame, ".eh_frame", true), functions = new Map<number, number>();
    const targets: { offset: number; section: number }[] = [];
    for (let at = offset(rela), end = at + size(rela); at < end; at += 24) targets.push({ offset: u64(d, at), section: sectionOf(link(rela), u32(d, at + 12)) });
    targets.sort((a, b) => a.offset - b.offset);
    let record = 0, next = 0;
    for (const target of targets) {
      const section = target.section;
      if (!isFrame) { users.set(section, 0); continue; }
      while (target.offset >= next) {
        record = next;
        const length = u32(d, offset(frame) + record);
        if (length === 0xffffffff) throw new Error("64-bit unwind record");
        next = record + 4 + length;
      }
      const common = u32(d, offset(frame) + record + 4) === 0, by = functions.get(record);
      if (!common && section > 0 && section < shnum && flags(section) & SHF_EXECINSTR) functions.set(record, section);
      else if (common || by === undefined) users.set(section, 0);
      else use(section, by);
    }
  }
  for (const [table, by] of users) {
    if (by === 0 || table <= 0 || table >= shnum) continue;
    const have = flags(table);
    if (!(have & SHF_ALLOC) || have & (SHF_EXECINSTR | SHF_LINK_ORDER | SHF_GROUP)) continue;
    set32(d, sh(table) + 8, have | SHF_LINK_ORDER);
    set32(d, sh(table) + 40, by);
    changed++;
  }
  return changed;
}

/**
 * Links each exception table in the ELF objects of `archive` (its bytes, which it changes in place) to the section of the one function that it
 * belongs to, and gives the number of sections it changed. One that several functions share stays as it is. `excludeDebug`: the linker leaves out debug information.
 */
export function linkUnwindTables(archive: Uint8Array, excludeDebug = false): number {
  let n = 0;
  for (const { data } of archiveMembers(archive)) n += linkObject(data, excludeDebug);
  return n;
}
