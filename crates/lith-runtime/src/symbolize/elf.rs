//! Just enough ELF64 (little endian) to find the DWARF sections of the running executable, detect compressed debug
//! sections (`SHF_COMPRESSED` or `.zdebug_*`), and look up `STT_FUNC` symbol names from `.symtab` as a fallback when
//! debug sections are compressed.
use std::vec::Vec;

/// Section contents by name; compressed sections are skipped so raw compressed bytes are never fed to the DWARF reader.
pub struct Elf<'a> {
    sections: Vec<(&'a [u8], &'a [u8])>,
    compressed_debug: bool,
    /// Optional `(symtab_bytes, strtab_bytes, entry_size)` for symbol-name fallback when debug sections are compressed.
    symtab: Option<(&'a [u8], &'a [u8], usize)>,
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at.checked_add(2)?)?.try_into().ok()?))
}
fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?))
}
fn u64_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(at..at.checked_add(8)?)?.try_into().ok()?))
}

const SHF_COMPRESSED: u64 = 0x800;
const SHT_SYMTAB: u32 = 2;
const SHT_STRTAB: u32 = 3;
const SHT_NOBITS: u32 = 8;
const STT_FUNC: u8 = 2;

struct SectionHeader<'a> {
    name: u32,
    ty: u32,
    flags: u64,
    link: u32,
    entsize: usize,
    data: &'a [u8],
}

/// The length of an ELF64 header. This and `size` are for a library inside an APK.
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub const HEADER: u64 = 64;

/// The size of the image whose header this is: the linker writes the section headers last.
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn size(header: &[u8]) -> Option<u64> {
    if header.get(..4)? != b"\x7fELF" || *header.get(4)? != 2 {
        return None;
    }
    u64_at(header, 0x28)?.checked_add(u64::from(u16_at(header, 0x3a)?) * u64::from(u16_at(header, 0x3c)?))
}

impl<'a> Elf<'a> {
    pub fn parse(file: &'a [u8]) -> Option<Elf<'a>> {
        // ELF64, little endian
        if file.get(..4)? != b"\x7fELF" || *file.get(4)? != 2 || *file.get(5)? != 1 {
            return None;
        }
        let shoff = usize::try_from(u64_at(file, 0x28)?).ok()?;
        let shentsize = u16_at(file, 0x3a)? as usize;
        let shnum = u16_at(file, 0x3c)? as usize;
        let shstrndx = u16_at(file, 0x3e)? as usize;
        if shentsize < 64 || shstrndx >= shnum {
            return None;
        }
        let header = |i: usize| -> Option<SectionHeader<'a>> {
            let at = shoff.checked_add(i.checked_mul(shentsize)?)?;
            let name = u32_at(file, at)?;
            let ty = u32_at(file, at.checked_add(4)?)?;
            let flags = u64_at(file, at.checked_add(8)?)?;
            let off = usize::try_from(u64_at(file, at.checked_add(0x18)?)?).ok()?;
            let size = usize::try_from(u64_at(file, at.checked_add(0x20)?)?).ok()?;
            let link = u32_at(file, at.checked_add(0x28)?)?;
            let entsize = usize::try_from(u64_at(file, at.checked_add(0x38)?)?).ok()?;
            // SHT_NOBITS (8) has no bytes in the file
            let data = if ty == SHT_NOBITS { &file[..0] } else { file.get(off..off.checked_add(size)?)? };
            Some(SectionHeader { name, ty, flags, link, entsize, data })
        };
        let names = header(shstrndx)?.data;
        let mut sections = Vec::new();
        let mut compressed_debug = false;
        let mut symtab = None;
        for i in 0..shnum {
            let Some(sh) = header(i) else { continue };
            let Some(tail) = names.get(sh.name as usize..) else { continue };
            let Some(end) = tail.iter().position(|&c| c == 0) else { continue };
            let sec_name = &tail[..end];
            if sec_name.starts_with(b".zdebug_") {
                compressed_debug = true;
                continue;
            }
            if sh.flags & SHF_COMPRESSED != 0 {
                if sec_name.starts_with(b".debug_") {
                    compressed_debug = true;
                }
                continue;
            }
            if sh.ty == SHT_SYMTAB && sh.entsize >= 24 && symtab.is_none() {
                if let Some(str_sh) = usize::try_from(sh.link)
                    .ok()
                    .filter(|&idx| idx < shnum)
                    .and_then(&header)
                    .filter(|h| h.ty == SHT_STRTAB && h.flags & SHF_COMPRESSED == 0)
                {
                    symtab = Some((sh.data, str_sh.data, sh.entsize));
                }
            }
            sections.push((sec_name, sh.data));
        }
        Some(Elf { sections, compressed_debug, symtab })
    }

    pub fn section(&self, name: &str) -> &'a [u8] {
        self.sections.iter().find(|(n, _)| *n == name.as_bytes()).map_or(&[], |(_, d)| d)
    }

    pub fn has_compressed_debug(&self) -> bool {
        self.compressed_debug
    }

    /// Look up the `STT_FUNC` symbol covering `addr` in `.symtab` (fallback when debug sections are compressed).
    pub fn symtab_function_at(&self, addr: u64) -> Option<&'a str> {
        let (syms, strs, entsize) = self.symtab?;
        if entsize < 24 {
            return None;
        }
        let mut off = 0usize;
        while let Some(next) = off.checked_add(entsize) {
            if next > syms.len() {
                break;
            }
            let st_name = u32_at(syms, off)? as usize;
            let st_info = *syms.get(off.checked_add(4)?)?;
            let st_value = u64_at(syms, off.checked_add(8)?)?;
            let st_size = u64_at(syms, off.checked_add(16)?)?;
            if (st_info & 0x0f) == STT_FUNC && st_size > 0 {
                if let Some(high) = st_value.checked_add(st_size) {
                    if addr >= st_value && addr < high {
                        if let Some(tail) = strs.get(st_name..) {
                            if let Some(end) = tail.iter().position(|&c| c == 0) {
                                if let Ok(name) = core::str::from_utf8(&tail[..end]) {
                                    if !name.is_empty() {
                                        return Some(name);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            off = next;
        }
        None
    }
}
