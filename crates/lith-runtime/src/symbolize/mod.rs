//! Return addresses → `at <function> (<file>:<line>:<column>)` through the running executable's own DWARF (the compiler's
//! line tables, packages/compiler/src/emit/debug/m5-debug.ts).
//!
//! - Linux: the executable is an ELF file that carries its `.debug_*` sections; addresses minus the load bias
//!   (`dl_iterate_phdr`, lith-core `platform::image`).
//! - macOS: the linker leaves DWARF in the object files, so the driver runs dsymutil after the link
//!   (packages/compiler/src/driver/toolchain/link.ts) and the DWARF lives in `<exe>.dSYM/Contents/Resources/DWARF/<exe name>`,
//!   a Mach-O whose `__DWARF` segment holds the same sections. The executable's own `__DWARF` segment is read first
//!   when it has one; a dSYM whose UUID is not the executable's is stale and ignored. Without either the trace is left
//!   out.
//!
//! Columns: M5 writes 1-based UTF-16 code unit columns directly into DWARF `!DILocation` at compile time (AD71-20), so
//! symbolization never reads `.ts` source files from disk and produces identical stack traces regardless of whether the
//! sources are present, moved, or modified.
//!
//! Compressed debug sections (`SHF_COMPRESSED` or `.zdebug_*`): this zero-dependency reader skips compressed payloads
//! without panicking and falls back gracefully to function symbol names (`DW_TAG_subprogram` if uncompressed, else ELF
//! `.symtab` `STT_FUNC`).
//!
//! The executable is read only when reporting a failure, never at throw or catch time.
use std::string::String;
use std::vec::Vec;

mod dwarf;
mod elf;
mod macho;
#[cfg(test)]
mod tests;

#[derive(Debug, PartialEq, Eq)]
pub struct Frame {
    pub function: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
}

/// `pcs` are return addresses (frames above the throw, innermost first). Frames with no line information (the
/// runtime's own, the support functions) are left out; no debug information at all gives an empty list.
pub fn symbolize(pcs: &[usize]) -> Vec<Frame> {
    // Linux's link opens the running image even after its path was replaced or removed; the path it spells does not.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let exe = std::path::PathBuf::from("/proc/self/exe");
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let Some(exe) = std::env::current_exe().ok() else { return Vec::new() };
    let Ok(bytes) = std::fs::read(&exe) else { return Vec::new() };
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let frames = symbolize_in(&bytes, crate::platform::image::main_executable_slide().unwrap_or(0), pcs);
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let frames = symbolize_apple(&exe, &bytes, pcs);
    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios")))]
    let frames: Vec<Frame> = {
        let _ = (&bytes, pcs);
        Vec::new()
    };
    frames
}

/// The executable's own `__DWARF` segment, else its dSYM's (when the UUIDs match).
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn symbolize_apple(exe: &std::path::Path, bytes: &[u8], pcs: &[usize]) -> Vec<Frame> {
    let slide = crate::platform::image::main_executable_slide().unwrap_or(0);
    let own = symbolize_in(bytes, slide, pcs);
    if !own.is_empty() {
        return own;
    }
    match dsym_of(exe).and_then(|p| std::fs::read(p).ok()) {
        Some(dsym) if same_uuid(bytes, &dsym) => symbolize_in(&dsym, slide, pcs),
        _ => Vec::new(),
    }
}

/// `<dir>/<name>.dSYM/Contents/Resources/DWARF/<name>`, dsymutil's default output for `<dir>/<name>`.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn dsym_of(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let name = exe.file_name()?;
    let mut bundle = name.to_os_string();
    bundle.push(".dSYM");
    Some(exe.with_file_name(bundle).join("Contents/Resources/DWARF").join(name))
}

/// The dSYM belongs to this executable: both carry the same `LC_UUID`.
pub fn same_uuid(exe: &[u8], dsym: &[u8]) -> bool {
    match (macho::MachO::parse(exe), macho::MachO::parse(dsym)) {
        (Some(a), Some(b)) => a.uuid.is_some() && a.uuid == b.uuid,
        _ => false,
    }
}

const DWARF_SECTIONS: [&str; 7] =
    [".debug_line", ".debug_info", ".debug_abbrev", ".debug_str", ".debug_line_str", ".debug_str_offsets", ".debug_addr"];

/// Same for an image already in memory, an ELF executable or a Mach-O executable / dSYM; `slide` is how far the loader
/// moved the executable from its link-time addresses (lith-core `platform::image::main_executable_slide`).
pub fn symbolize_in(image: &[u8], slide: u64, pcs: &[usize]) -> Vec<Frame> {
    let (found, has_compressed_debug, parsed_elf): ([&[u8]; 7], bool, Option<elf::Elf<'_>>) =
        if let Some(elf) = elf::Elf::parse(image) {
            let sections = DWARF_SECTIONS.map(|n| elf.section(n));
            let compressed = elf.has_compressed_debug();
            (sections, compressed, Some(elf))
        } else if let Some(macho) = macho::MachO::parse(image) {
            let sections = DWARF_SECTIONS.map(|n| macho.dwarf(n));
            let compressed = macho.has_compressed_debug();
            (sections, compressed, None)
        } else {
            return Vec::new();
        };
    let [line, info, abbrev, str_, line_str, str_offsets, addr] = found;
    let sections = dwarf::Sections { line, info, abbrev, str_, line_str, str_offsets, addr };
    let lines = dwarf::parse_lines(&sections);
    if lines.is_none() && !has_compressed_debug {
        return Vec::new();
    }
    let functions = dwarf::parse_functions(&sections).unwrap_or_default();
    let mut frames = Vec::new();
    for &pc in pcs {
        // a return address points after the call: the call instruction is the byte before it
        let Some(addr) = (pc as u64).checked_sub(1).and_then(|a| a.checked_sub(slide)) else { continue };
        if let Some(at) = lines.as_ref().and_then(|t| t.lookup(addr)) {
            let function = dwarf::function_at(&functions, addr)
                .or_else(|| has_compressed_debug.then(|| parsed_elf.as_ref().and_then(|e| e.symtab_function_at(addr))).flatten())
                .unwrap_or("<anonymous>");
            frames.push(Frame { function: function.into(), file: at.file.into(), line: at.line, column: at.col });
        } else if has_compressed_debug {
            if let Some(function) = dwarf::function_at(&functions, addr)
                .or_else(|| parsed_elf.as_ref().and_then(|e| e.symtab_function_at(addr)))
            {
                frames.push(Frame { function: function.into(), file: String::new(), line: 0, column: 0 });
            }
        }
    }
    frames
}

/// `    at <function> (<file>:<line>:<column>)` lines, the form Node's stack traces use; symbol-only fallback frames
/// (when debug line tables were compressed) print `    at <function>`.
pub fn format(frames: &[Frame]) -> String {
    let mut out = String::new();
    for f in frames {
        if f.file.is_empty() && f.line == 0 && f.column == 0 {
            out.push_str(&std::format!("    at {}\n", f.function));
        } else {
            out.push_str(&std::format!("    at {} ({}:{}:{})\n", f.function, f.file, f.line, f.column));
        }
    }
    out
}
