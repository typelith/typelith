//! Return addresses → `at <function> (<file>:<line>:<column>)` through the running executable's own DWARF (the compiler's
//! line tables, packages/compiler/src/emit/debug/m5-debug.ts).
//!
//! - Linux: the executable is an ELF file that carries its `.debug_*` sections; addresses minus the load bias
//!   (`dl_iterate_phdr`, lith-core `platform::image`).
//! - macOS: the linker leaves DWARF in the object files, so the driver runs dsymutil after the link
//!   (packages/compiler/src/driver/toolchain/link.ts) and the DWARF lives in `<exe>.dSYM/Contents/Resources/DWARF/<exe name>`,
//!   a Mach-O whose `__DWARF` segment holds the same sections. The executable's own `__DWARF` segment is read first
//!   when it has one; a dSYM whose UUID is not the executable's is stale and ignored. A file is taken only for the
//!   UUID of the image in memory: with the dSYM in place, the frames are named after the executable was removed. A program
//!   whose executable and dSYM were both replaced by another build, or that has neither file, has no trace.
//!
//! Columns: M5 writes 1-based UTF-16 code unit columns directly into DWARF `!DILocation` at compile time (AD71-20), so
//! symbolization never reads `.ts` source files from disk and produces identical stack traces regardless of whether the
//! sources are present, moved, or modified.
//!
//! Compressed debug sections (`SHF_COMPRESSED` or `.zdebug_*`): this zero-dependency reader skips compressed payloads
//! without panicking and falls back gracefully to function symbol names (`DW_TAG_subprogram` if uncompressed, else ELF
//! `.symtab` `STT_FUNC`).
//!
//! The executable is read only when an error is printed or reported, never at throw or catch time.
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::string::String;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::vec::Vec;

mod dwarf;
mod elf;
mod macho;
#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub function: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
}

struct Loaded {
    sections: [&'static [u8]; 7],
    next: *const Loaded,
}
// Of code that was loaded while the program ran. A list that only grows, read while another thread adds to it.
static LOADED: AtomicPtr<Loaded> = AtomicPtr::new(std::ptr::null_mut());

/// For an object of such code: its DWARF sections, in the order of `DWARF_SECTIONS`. The code and they stay mapped, and
/// no two objects share an address, so a return address is in the tables of one object at most.
pub fn add_loaded(sections: [&'static [u8]; 7]) {
    let node = Box::into_raw(Box::new(Loaded { sections, next: std::ptr::null() }));
    let mut head = LOADED.load(Ordering::Relaxed);
    loop {
        // SAFETY: the node is not published yet.
        unsafe { (*node).next = head; }
        match LOADED.compare_exchange_weak(head, node, Ordering::Release, Ordering::Relaxed) {
            Ok(_) => return,
            Err(changed) => head = changed,
        }
    }
}

fn loaded() -> impl Iterator<Item = [&'static [u8]; 7]> {
    let mut at: *const Loaded = LOADED.load(Ordering::Acquire);
    std::iter::from_fn(move || {
        // SAFETY: a published node is never changed or freed.
        let node = unsafe { at.as_ref() }?;
        at = node.next;
        Some(node.sections)
    })
}

/// `pcs` are return addresses (frames above the throw, innermost first). Frames with no line information (the
/// runtime's own, the support functions) are left out; no debug information at all gives an empty list. A frame of
/// patched code is found in the tables that came with its patch.
pub fn symbolize(pcs: &[usize]) -> Vec<Frame> {
    // Reading the executable takes tens of milliseconds, and a callback that fails at every frame of an animation asks for
    // the same trace each time. A patch brings its tables when it is committed, so what was read before does not count.
    // One per thread: LLVM merges a static with others of the crate, and a release program would keep those of hot reload.
    std::thread_local! { static KNOWN: RefCell<BTreeMap<(usize, Box<[usize]>), Vec<Frame>>> = const { RefCell::new(BTreeMap::new()) }; }
    let key = (loaded().count(), pcs.into());
    let remembered = KNOWN.try_with(|known| {
        let mut known = known.borrow_mut();
        if let Some(frames) = known.get(&key) {
            return frames.clone();
        }
        if known.len() == 64 {
            known.clear();
        }
        let frames = read_frames(pcs);
        known.insert(key, frames.clone());
        frames
    });
    remembered.unwrap_or_else(|_| read_frames(pcs)) // the thread is ending
}

fn read_frames(pcs: &[usize]) -> Vec<Frame> {
    // Linux's link opens the running image even after its path was replaced or removed; the path it spells does not.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let exe = std::path::PathBuf::from("/proc/self/exe");
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let exe = std::env::current_exe().unwrap_or_default();
    let bytes = std::fs::read(&exe).unwrap_or_default();
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let own = Tables::of_image(&bytes, crate::platform::image::main_executable_slide().unwrap_or(0));
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let dsym;
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let own = {
        // The executable's own `__DWARF` segment, else its dSYM's. The file at the executable's path may be gone or be another
        // build by now, so only the image in memory says what is running: a file is read only when it has that image's UUID.
        let slide = crate::platform::image::main_executable_slide().unwrap_or(0);
        let running = crate::platform::image::main_executable_commands().unwrap_or_default();
        match Tables::of_image(&bytes, slide).filter(|_| same_uuid(running, &bytes)) {
            Some(own) => Some(own),
            None => {
                dsym = dsym_of(&exe).and_then(|p| std::fs::read(p).ok()).filter(|d| same_uuid(running, d)).unwrap_or_default();
                Tables::of_image(&dsym, slide)
            }
        }
    };
    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios")))]
    let own: Option<Tables> = {
        let _ = &bytes;
        None
    };
    let patches: Vec<Tables> = loaded()
        .filter_map(|[line, info, abbrev, str_, line_str, str_offsets, addr]| {
            // The addresses in them are where the patch was linked to.
            Tables::of_sections(&dwarf::Sections { line, info, abbrev, str_, line_str, str_offsets, addr }, None, false, 0)
        })
        .collect();
    pcs.iter().filter_map(|&pc| own.iter().chain(&patches).find_map(|t| t.frame(pc))).collect()
}

/// `<dir>/<name>.dSYM/Contents/Resources/DWARF/<name>`, dsymutil's default output for `<dir>/<name>`.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn dsym_of(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let name = exe.file_name()?;
    let mut bundle = name.to_os_string();
    bundle.push(".dSYM");
    Some(exe.with_file_name(bundle).join("Contents/Resources/DWARF").join(name))
}

/// Both are one build: they carry the same `LC_UUID`. Only header and load commands are read, so either may be the start of
/// an image, as the loader has it in memory.
pub fn same_uuid(image: &[u8], file: &[u8]) -> bool {
    macho::uuid(image).is_some_and(|uuid| macho::uuid(file) == Some(uuid))
}

const DWARF_SECTIONS: [&str; 7] =
    [".debug_line", ".debug_info", ".debug_abbrev", ".debug_str", ".debug_line_str", ".debug_str_offsets", ".debug_addr"];

/// Same for an image already in memory, an ELF executable or a Mach-O executable / dSYM; `slide` is how far the loader
/// moved the executable from its link-time addresses (lith-core `platform::image::main_executable_slide`).
pub fn symbolize_in(image: &[u8], slide: u64, pcs: &[usize]) -> Vec<Frame> {
    let Some(tables) = Tables::of_image(image, slide) else { return Vec::new() };
    pcs.iter().filter_map(|&pc| tables.frame(pc)).collect()
}

/// The line table and functions of one stretch of code.
struct Tables<'a> {
    lines: Option<dwarf::LineTable>,
    functions: Vec<dwarf::Function>,
    elf: Option<elf::Elf<'a>>,
    compressed: bool,
    slide: u64,
}

impl<'a> Tables<'a> {
    fn of_image(image: &'a [u8], slide: u64) -> Option<Self> {
        let (found, compressed, elf): ([&[u8]; 7], bool, Option<elf::Elf<'a>>) = if let Some(elf) = elf::Elf::parse(image) {
            let sections = DWARF_SECTIONS.map(|n| elf.section(n));
            let compressed = elf.has_compressed_debug();
            (sections, compressed, Some(elf))
        } else if let Some(macho) = macho::MachO::parse(image) {
            let sections = DWARF_SECTIONS.map(|n| macho.dwarf(n));
            let compressed = macho.has_compressed_debug();
            (sections, compressed, None)
        } else {
            return None;
        };
        let [line, info, abbrev, str_, line_str, str_offsets, addr] = found;
        Self::of_sections(&dwarf::Sections { line, info, abbrev, str_, line_str, str_offsets, addr }, elf, compressed, slide)
    }

    fn of_sections(sections: &dwarf::Sections, elf: Option<elf::Elf<'a>>, compressed: bool, slide: u64) -> Option<Self> {
        // No section is no table: the executable of a macOS program has none, and then its dSYM is read.
        let lines = if sections.line.is_empty() { None } else { dwarf::parse_lines(sections) };
        if lines.is_none() && !compressed {
            return None;
        }
        let functions = dwarf::parse_functions(sections).unwrap_or_default();
        Some(Self { lines, functions, elf, compressed, slide })
    }

    fn frame(&self, pc: usize) -> Option<Frame> {
        // a return address points after the call: the call instruction is the byte before it
        let addr = (pc as u64).checked_sub(1)?.checked_sub(self.slide)?;
        let symbol = |addr| self.elf.as_ref().and_then(|e| e.symtab_function_at(addr));
        if let Some(at) = self.lines.as_ref().and_then(|t| t.lookup(addr)) {
            let function = dwarf::function_at(&self.functions, addr)
                .or_else(|| self.compressed.then(|| symbol(addr)).flatten())
                .unwrap_or("<anonymous>");
            Some(Frame { function: function.into(), file: at.file.into(), line: at.line, column: at.col })
        } else if self.compressed {
            let function = dwarf::function_at(&self.functions, addr).or_else(|| symbol(addr))?;
            Some(Frame { function: function.into(), file: String::new(), line: 0, column: 0 })
        } else {
            None
        }
    }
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
