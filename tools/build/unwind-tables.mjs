// The linker drops a function that nothing calls, but not the exception table that the unwinder reads for it: the record of the function in
// .eh_frame refers to the table and keeps it, unless the section of the table says which section it belongs to (SHF_LINK_ORDER). LLVM says it
// only when it is told of binutils 2.36 or later, and rustc has no way to tell it. So the packer says it, in the object files.
import { archiveMembers } from "../../packages/compiler/src/driver/toolchain/archive.ts";

const SHT_RELA = 4, SHT_SYMTAB_SHNDX = 18, SHF_ALLOC = 2, SHF_EXECINSTR = 4, SHF_LINK_ORDER = 0x80, SHF_GROUP = 0x200;

function elfSections(d) {
  if (d.length < 64 || d.readUInt32BE(0) !== 0x7f454c46 || d[4] !== 2 || d[5] !== 1 || d.readUInt16LE(16) !== 1) return;
  const at = Number(d.readBigUInt64LE(0x28)), first = d.readUInt16LE(0x3c), last = d.readUInt16LE(0x3e);
  // With 65280 sections or more the count and the index of the names are in the first one
  const count = first || Number(d.readBigUInt64LE(at + 0x20)), names = last === 0xffff ? d.readUInt32LE(at + 0x28) : last;
  const sections = Array.from({ length: count }, (_, i) => {
    const h = at + i * 64, start = Number(d.readBigUInt64LE(h + 24)), size = Number(d.readBigUInt64LE(h + 32));
    return { header: h, name: d.readUInt32LE(h), type: d.readUInt32LE(h + 4), flags: Number(d.readBigUInt64LE(h + 8)), link: d.readUInt32LE(h + 40), info: d.readUInt32LE(h + 44), start, size };
  });
  for (const s of sections) { const from = sections[names].start + s.name; s.name = d.toString("latin1", from, d.indexOf(0, from)); }
  return sections;
}

function linkObject(d) {
  const sections = elfSections(d);
  if (!sections) return 0;
  const wide = sections.find(s => s.type === SHT_SYMTAB_SHNDX);
  const sectionOf = (symtab, symbol) => {
    const index = d.readUInt16LE(sections[symtab].start + symbol * 24 + 6);
    return index === 0xffff ? d.readUInt32LE(wide.start + symbol * 4) : index;
  };
  const users = new Map(); // section: the functions whose records refer to it, or undefined where something else does
  for (const rela of sections.filter(s => s.type === SHT_RELA)) {
    const frame = sections[rela.info].name === ".eh_frame" ? sections[rela.info] : undefined, functions = new Map();
    const targets = Array.from({ length: rela.size / 24 }, (_, i) => {
      const at = rela.start + i * 24;
      return { offset: Number(d.readBigUInt64LE(at)), section: sectionOf(rela.link, d.readUInt32LE(at + 12)) };
    }).sort((a, b) => a.offset - b.offset);
    let record = 0, next = 0;
    for (const { offset, section } of targets) {
      if (!frame) { users.set(section, undefined); continue; }
      while (offset >= next) {
        record = next;
        const length = d.readUInt32LE(frame.start + record);
        if (length === 0xffffffff) throw Error("64-bit unwind record");
        next = record + 4 + length;
      }
      const common = d.readUInt32LE(frame.start + record + 4) === 0;
      if (!common && sections[section]?.flags & SHF_EXECINSTR) functions.set(record, section);
      else if (common || !functions.has(record)) users.set(section, undefined);
      else if (!users.has(section)) users.set(section, [functions.get(record)]);
      else users.get(section)?.push(functions.get(record));
    }
  }
  let linked = 0;
  for (const [table, functions] of users) {
    const { header, flags } = sections[table] ?? {};
    if (functions?.length !== 1 || !(flags & SHF_ALLOC) || flags & (SHF_EXECINSTR | SHF_LINK_ORDER | SHF_GROUP)) continue;
    d.writeBigUInt64LE(BigInt(flags | SHF_LINK_ORDER), header + 8);
    d.writeUInt32LE(functions[0], header + 40);
    linked++;
  }
  return linked;
}

/**
 * Links each exception table in the ELF objects of `archive` (its bytes, which it changes in place) to the section of the one function that it
 * belongs to, and gives the number of tables. One that several functions share stays as it is.
 */
export const linkUnwindTables = archive => archiveMembers(archive)
  .reduce((n, { data }) => n + linkObject(Buffer.from(data.buffer, data.byteOffset, data.byteLength)), 0);
