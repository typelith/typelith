//! Return addresses → `at <function> (<file>:<line>:<column>)` through the DWARF of the running program (the compiler's
//! line tables, packages/compiler/src/emit/debug/m5-debug.ts). The program is the executable, or a library: in an Android
//! application and in the host of a library build (lith-core `platform::image`).
//!
//! - Linux and Android: an ELF file that carries its `.debug_*` sections; addresses minus the load bias.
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
//! The executable is read when somebody asks for the text, never when an error is made, thrown or caught.
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::string::String;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::vec::Vec;

use lith_core::jit_exec::ObjectDwarf;

use crate::platform::image::{image_of, Image};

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
    /// A constructor of an error and the like: `stack` begins below it.
    pub makes_error: bool,
    /// Of the standard library: `stack` ends before the ones that called into the program.
    pub library: bool,
    /// A suspended caller of an async function, which `stack` calls `at async`.
    pub awaiting: bool,
}

/// How many frames a trace shows, as in Node (`Error.stackTraceLimit`).
pub const SHOWN: usize = 10;

// An entry of a trace is a return address, or a suspended caller: AWAITING with the address of the adapter of its
// coroutine step and its state, or with ELEMENT and the index of a value that `Promise.all` waits for.
const AWAITING: usize = 1 << 63;
const ELEMENT: usize = 1 << 62;
const STATE_SHIFT: u32 = 48;
const STATE_MAX: usize = (1 << 14) - 1;
const ADDRESS: usize = (1 << STATE_SHIFT) - 1;

/// The entry of the coroutine suspended in `state`, none for a state too large to be named.
pub fn awaiting(adapter: usize, state: usize) -> Option<usize> {
    (state <= STATE_MAX).then_some(AWAITING | (state << STATE_SHIFT) | (adapter & ADDRESS))
}

/// The entry of element `index` of a `Promise.all`.
pub fn element(index: usize) -> usize {
    AWAITING | ELEMENT | (index & ADDRESS)
}

struct Loaded {
    sections: ObjectDwarf,
    next: *const Loaded,
}
// Of code that was loaded while the program ran. A list that only grows, read while another thread adds to it.
static LOADED: AtomicPtr<Loaded> = AtomicPtr::new(std::ptr::null_mut());

/// For an object of such code: its DWARF sections. The code and they stay mapped, and
/// no two objects share an address, so a return address is in the tables of one object at most.
pub fn add_loaded(sections: ObjectDwarf) {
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

fn loaded() -> impl Iterator<Item = ObjectDwarf> {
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

/// The bytes that have the tables of `image`; empty when there are none.
fn debug_file(image: &Image) -> Vec<u8> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        // Its own `__DWARF` segment, else its dSYM's. The file at its path may be gone or be another build by now, so only the image in
        // memory says what is running: a file is read only when it has that image's UUID.
        let same = |file: &std::path::Path| std::fs::read(file).ok().filter(|bytes| same_uuid(image.commands, bytes));
        let own = same(&image.file).filter(|bytes| Tables::of_image(bytes, image.slide, &[]).is_some());
        own.or_else(|| same(&dsym_of(&image.file)?)).unwrap_or_default()
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        read_image(image).unwrap_or_default()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
fn read_image(image: &Image) -> std::io::Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    if image.offset == 0 {
        return std::fs::read(&image.file);
    }
    // Inside an APK, which may be many times its size
    let mut file = std::fs::File::open(&image.file)?;
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(image.offset))?;
    file.by_ref().take(elf::HEADER).read_to_end(&mut bytes)?;
    let rest = elf::size(&bytes).unwrap_or(0).saturating_sub(elf::HEADER);
    file.take(rest).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn read_frames(pcs: &[usize]) -> Vec<Frame> {
    // The runtime is linked into the program: where it is, the program is.
    let image = image_of(read_frames as fn(&[usize]) -> Vec<Frame> as usize);
    let bytes = image.as_ref().map(debug_file).unwrap_or_default();
    let own = image.and_then(|image| Tables::of_image(&bytes, image.slide, pcs));
    let patches: Vec<Tables> = loaded()
        .filter_map(|[line, info, abbrev, str_, line_str, str_offsets, addr]| {
            // The addresses in them are where the patch was linked to. The lists of ranges are for inlined calls, and development code has none.
            let sections = dwarf::Sections { line, info, abbrev, str_, line_str, str_offsets, addr, ranges: &[], rnglists: &[] };
            Tables::of_sections(&sections, None, false, 0, pcs)
        })
        .collect();
    pcs.iter().flat_map(|&pc| {
        if pc & (AWAITING | ELEMENT) == AWAITING | ELEMENT {
            let function = std::format!("Promise.all (index {})", pc & ADDRESS);
            return std::vec![Frame { function, file: String::new(), line: 0, column: 0, makes_error: false, library: false, awaiting: true }];
        }
        own.iter().chain(&patches).map(|t| t.frames(pc)).find(|f| !f.is_empty()).unwrap_or_default()
    }).collect()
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

const DWARF_SECTIONS: [&str; 9] = [
    ".debug_line", ".debug_info", ".debug_abbrev", ".debug_str", ".debug_line_str", ".debug_str_offsets", ".debug_addr", ".debug_ranges", ".debug_rnglists",
];

/// Same for an image already in memory, an ELF executable or a Mach-O executable / dSYM; `slide` is how far the loader
/// moved it from its link-time addresses.
pub fn symbolize_in(image: &[u8], slide: u64, pcs: &[usize]) -> Vec<Frame> {
    let Some(tables) = Tables::of_image(image, slide, pcs) else { return Vec::new() };
    pcs.iter().flat_map(|&pc| tables.frames(pc)).collect()
}

/// The line table and functions of one stretch of code, and the inlined calls around the addresses that were asked for.
struct Tables<'a> {
    lines: Option<dwarf::LineTable>,
    functions: dwarf::Functions,
    elf: Option<elf::Elf<'a>>,
    compressed: bool,
    slide: u64,
}

impl<'a> Tables<'a> {
    fn of_image(image: &'a [u8], slide: u64, pcs: &[usize]) -> Option<Self> {
        let (found, compressed, elf): ([&[u8]; 9], bool, Option<elf::Elf<'a>>) = if let Some(elf) = elf::Elf::parse(image) {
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
        let [line, info, abbrev, str_, line_str, str_offsets, addr, ranges, rnglists] = found;
        let sections = dwarf::Sections { line, info, abbrev, str_, line_str, str_offsets, addr, ranges, rnglists };
        Self::of_sections(&sections, elf, compressed, slide, pcs)
    }

    fn of_sections(sections: &dwarf::Sections, elf: Option<elf::Elf<'a>>, compressed: bool, slide: u64, pcs: &[usize]) -> Option<Self> {
        // No section is no table: the executable of a macOS program has none, and then its dSYM is read.
        let lines = if sections.line.is_empty() { None } else { dwarf::parse_lines(sections) };
        if lines.is_none() && !compressed {
            return None;
        }
        let functions = dwarf::parse_functions(sections, &pcs.iter().filter(|&&pc| pc & AWAITING == 0).filter_map(|&pc| address(pc, slide)).collect::<Vec<_>>()).unwrap_or_default();
        Some(Self { lines, functions, elf, compressed, slide })
    }

    /// One address stands for a frame of each function that was inlined there, the innermost first; none when it is not of this code.
    fn frames(&self, pc: usize) -> Vec<Frame> {
        let mut frames = Vec::new();
        if pc & AWAITING != 0 {
            frames.extend(self.suspended(pc));
            return frames;
        }
        let Some(addr) = address(pc, self.slide) else { return frames };
        let symbol = || self.compressed.then(|| self.elf.as_ref()?.symtab_function_at(addr)).flatten();
        let own = self.functions.at(addr).or_else(|| Some(dwarf::Name { text: symbol()?.into(), makes_error: false, library: false }));
        let Some(mut at) = self.lines.as_ref().and_then(|t| t.lookup(addr)) else {
            if let Some(own) = own.filter(|_| self.compressed) {
                frames.push(Frame { function: own.text, file: String::new(), line: 0, column: 0, makes_error: false, library: false, awaiting: false });
            }
            return frames;
        };
        let mut push = |name: dwarf::Name, at: &dwarf::Location| {
            // the instructions of a coroutine's adapter, which is no function of the program
            if at.line == 0 && at.col == 0 {
                return;
            }
            let function = if name.text.is_empty() { "<anonymous>".into() } else { name.text };
            frames.push(Frame { function, file: at.file.into(), line: at.line, column: at.col, makes_error: name.makes_error, library: name.library, awaiting: false });
        };
        // The line belongs to the innermost function, and each of the others has the place of the call.
        for (name, call) in self.functions.inlined(addr) {
            push(name, &at);
            let Some(place) = self.lines.as_ref().and_then(|t| t.call(call)) else { break };
            at = place;
        }
        push(own.unwrap_or_default(), &at);
        frames
    }

    /// The place where a suspended caller waits; none when it is not of this code, or an `await` of the library.
    fn suspended(&self, entry: usize) -> Option<Frame> {
        let adapter = ((entry & ADDRESS) as u64).checked_sub(self.slide)?;
        let (name, place) = self.functions.label(adapter, ((entry >> STATE_SHIFT) & STATE_MAX) as u64)?;
        let at = self.lines.as_ref()?.call(place)?;
        Some(Frame { function: name.text, file: at.file.into(), line: at.line, column: at.col, makes_error: false, library: false, awaiting: true })
    }
}

/// A return address points after the call: the call instruction is the byte before it.
fn address(pc: usize, slide: u64) -> Option<u64> {
    (pc as u64).checked_sub(1)?.checked_sub(slide)
}

/// The frames of the place where an error was made, which begin below the functions that made it.
pub fn of_error(pcs: &[usize]) -> String {
    let mut frames = symbolize(pcs);
    // the element of a `Promise.all` says nothing where no frame could be read
    if frames.iter().all(|f| f.awaiting && f.line == 0) {
        return String::new();
    }
    let stack = frames.iter().position(|f| f.awaiting).unwrap_or(frames.len());
    let on_stack = &frames[..stack];
    let start = on_stack.iter().take_while(|f| f.makes_error).count();
    // Behind the last function of the program only the library's job runner and event dispatch are left, which Node
    // does not list. A stack without one of the program stays whole.
    let end = on_stack.iter().rposition(|f| !f.library).map_or(stack, |last| last + 1);
    frames.drain(end.max(start)..stack);
    frames.drain(..start);
    format(&frames)
}

/// `    at <function> (<file>:<line>:<column>)` lines, the form Node's stack traces use; symbol-only fallback frames
/// (when debug line tables were compressed) print `    at <function>`.
pub fn format(frames: &[Frame]) -> String {
    let mut out = String::new();
    for f in frames.iter().take(SHOWN) {
        let awaiting = if f.awaiting { "async " } else { "" };
        if f.file.is_empty() && f.line == 0 && f.column == 0 {
            out.push_str(&std::format!("    at {awaiting}{}\n", f.function));
        } else {
            out.push_str(&std::format!("    at {awaiting}{} ({}:{}:{})\n", f.function, f.file, f.line, f.column));
        }
    }
    out
}
