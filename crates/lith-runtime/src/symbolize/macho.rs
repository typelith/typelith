//! Just enough Mach-O (64-bit, little endian, thin) to find the DWARF sections of the running executable or of its
//! dSYM companion, and the UUID that ties the two together.
use std::vec::Vec;

const MH_MAGIC_64: u32 = 0xfeed_facf;
const LC_SEGMENT_64: u32 = 0x19;
const LC_UUID: u32 = 0x1b;
/// `S_ZEROFILL`, `S_GB_ZEROFILL`, `S_THREAD_LOCAL_ZEROFILL`: no bytes in the file.
const ZEROFILL: [u32; 3] = [0x1, 0xc, 0x12];
const SECTION_TYPE: u32 = 0xff;

pub struct MachO<'a> {
    /// `LC_UUID`, when present: the linker's identity of this image, copied into its dSYM by dsymutil.
    pub uuid: Option<[u8; 16]>,
    /// (segment name, section name, contents).
    sections: Vec<(&'a [u8], &'a [u8], &'a [u8])>,
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?))
}
fn u64_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(at..at.checked_add(8)?)?.try_into().ok()?))
}

/// A fixed 16-byte name field: NUL-terminated unless it uses all 16 bytes (`__debug_line_str`).
fn name16(b: &[u8], at: usize) -> Option<&[u8]> {
    let field = b.get(at..at.checked_add(16)?)?;
    Some(&field[..field.iter().position(|&c| c == 0).unwrap_or(16)])
}

/// The load commands of a thin 64-bit little-endian Mach-O, each with its number and all its bytes; `None` for anything
/// else, fat files included, or when the commands run past the end of `file`.
fn load_commands(file: &[u8]) -> Option<Vec<(u32, &[u8])>> {
    if u32_at(file, 0)? != MH_MAGIC_64 {
        return None;
    }
    let ncmds = u32_at(file, 16)? as usize;
    let sizeofcmds = u32_at(file, 20)? as usize;
    let commands = file.get(32..32usize.checked_add(sizeofcmds)?)?;
    let mut found = Vec::new();
    let mut at = 0usize;
    for _ in 0..ncmds {
        let cmd = u32_at(commands, at)?;
        let size = u32_at(commands, at.checked_add(4)?)? as usize;
        if size < 8 {
            return None;
        }
        let next = at.checked_add(size)?;
        found.push((cmd, commands.get(at..next)?));
        at = next;
    }
    Some(found)
}

fn uuid_command(body: &[u8]) -> Option<[u8; 16]> {
    body.get(8..24)?.try_into().ok()
}

/// `LC_UUID` of the image that starts with these bytes.
pub fn uuid(image: &[u8]) -> Option<[u8; 16]> {
    load_commands(image)?.into_iter().find(|(cmd, _)| *cmd == LC_UUID).and_then(|(_, body)| uuid_command(body))
}

impl<'a> MachO<'a> {
    /// `None` for anything that is not a thin 64-bit little-endian Mach-O (fat files included) or whose load commands
    /// run out of the file.
    pub fn parse(file: &'a [u8]) -> Option<MachO<'a>> {
        let commands = load_commands(file)?;
        let mut uuid = None;
        let mut sections = Vec::new();
        for (cmd, body) in commands {
            match cmd {
                LC_UUID => uuid = Some(uuid_command(body)?),
                LC_SEGMENT_64 => {
                    let segment = name16(body, 8)?;
                    let nsects = u32_at(body, 64)? as usize;
                    for i in 0..nsects {
                        let s = 72usize.checked_add(i.checked_mul(80)?)?;
                        let name = name16(body, s)?;
                        let sec_size = usize::try_from(u64_at(body, s.checked_add(40)?)?).ok()?;
                        let offset = u32_at(body, s.checked_add(48)?)? as usize;
                        let flags = u32_at(body, s.checked_add(64)?)?;
                        let data = if ZEROFILL.contains(&(flags & SECTION_TYPE)) {
                            &file[..0]
                        } else {
                            file.get(offset..offset.checked_add(sec_size)?)?
                        };
                        sections.push((segment, name, data));
                    }
                }
                _ => {}
            }
        }
        Some(MachO { uuid, sections })
    }

    /// The contents of `segment,section`; empty when absent.
    pub fn section(&self, segment: &str, section: &str) -> &'a [u8] {
        self.sections
            .iter()
            .find(|(g, n, _)| *g == segment.as_bytes() && *n == section.as_bytes())
            .map_or(&[], |(_, _, d)| d)
    }

    /// True if `__DWARF` carries GNU-style compressed `__zdebug_*` sections that this reader does not decompress.
    pub fn has_compressed_debug(&self) -> bool {
        self.sections.iter().any(|(g, n, _)| *g == b"__DWARF" && n.starts_with(b"__zdebug_"))
    }

    /// `__DWARF,<name>`, where `name` is the ELF section name (`.debug_line`) in Mach-O spelling: `__` instead of `.`,
    /// cut to the 16 bytes a section name has (`.debug_str_offsets` → `__debug_str_offs`).
    pub fn dwarf(&self, elf_name: &str) -> &'a [u8] {
        let mut name = std::string::String::from("__");
        name.push_str(elf_name.trim_start_matches('.'));
        name.truncate(16);
        self.section("__DWARF", &name)
    }
}
