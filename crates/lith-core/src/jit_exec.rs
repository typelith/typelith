//! The hot-patch code arena. The executor reserves one address range per process at its
//! handshake and tells the driver where it is, so the driver links each batch locally
//! before anything is sent. A committed batch is filled while writable, then sealed with
//! its final protections. Committed pages stay mapped for the rest of the process:
//! published slots may address any generation.
use core::ffi::c_void;
use std::{io, ptr::NonNull};

/// The DWARF sections of one object of a batch, in the order `.debug_line`, `_info`, `_abbrev`, `_str`, `_line_str`,
/// `_str_offsets`, `_addr`: the order of their descriptors (`SEG_DWARF + i`).
pub type ObjectDwarf = [&'static [u8]; DWARF_SECTIONS];
pub const DWARF_SECTIONS: usize = 7;

/// The section of `SEG_DWARF + i`, else None.
fn dwarf_section(protection: u8) -> Option<usize> {
    let i = protection.checked_sub(lith_abi::SEG_DWARF)? as usize;
    (i < DWARF_SECTIONS).then_some(i)
}

/// The executor's patch address range; batches fill it from the front, never twice.
pub struct CodeArena {
    base: NonNull<c_void>,
    len: usize,
    used: usize,
    #[cfg(target_os = "ios")]
    writable: usize,
}

/// A committed batch: its entry address inside the arena.
pub struct CodeBatch {
    entry: usize,
    dwarf: Vec<ObjectDwarf>,
}

pub fn page_size() -> io::Result<usize> {
    match crate::platform::memory::page_size() {
        Ok(n) if n > 0 => Ok(n),
        Err(crate::platform::Error::System(code)) => Err(io::Error::from_raw_os_error(code as i32)),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid hot patch segment")
}

fn read_eh_byte(content: &[u8], rel: usize) -> u8 {
    content.get(rel).copied().unwrap_or(0)
}

fn read_eh_u32(content: &[u8], rel: usize) -> u32 {
    u32::from_ne_bytes([
        read_eh_byte(content, rel),
        read_eh_byte(content, rel + 1),
        read_eh_byte(content, rel + 2),
        read_eh_byte(content, rel + 3),
    ])
}

fn read_eh_u64(content: &[u8], rel: usize) -> u64 {
    u64::from_ne_bytes([
        read_eh_byte(content, rel),
        read_eh_byte(content, rel + 1),
        read_eh_byte(content, rel + 2),
        read_eh_byte(content, rel + 3),
        read_eh_byte(content, rel + 4),
        read_eh_byte(content, rel + 5),
        read_eh_byte(content, rel + 6),
        read_eh_byte(content, rel + 7),
    ])
}

/// Validate DWARF CIE/FDE record framing for a relocated `.eh_frame` range inside a read-only
/// segment before committing memory or handing the range to the platform unwinder.
fn validate_eh_frame(content: &[u8], rel_start: usize, eh_size: usize) -> io::Result<()> {
    if eh_size < 4 { return Err(invalid()); }
    let mut pos = 0usize;
    let mut terminated = false;
    while pos < eh_size {
        if eh_size - pos < 4 { return Err(invalid()); }
        let len = read_eh_u32(content, rel_start + pos);
        if len == 0 {
            terminated = true;
            break;
        }
        let next = if len == u32::MAX {
            if eh_size - pos < 12 { return Err(invalid()); }
            let len64 = read_eh_u64(content, rel_start + pos + 4);
            let body = usize::try_from(len64).map_err(|_| invalid())?;
            if body < 8 { return Err(invalid()); }
            pos.checked_add(12).and_then(|n| n.checked_add(body)).ok_or_else(invalid)?
        } else {
            let body = len as usize;
            if body < 4 { return Err(invalid()); }
            pos.checked_add(4).and_then(|n| n.checked_add(body)).ok_or_else(invalid)?
        };
        if next > eh_size { return Err(invalid()); }
        pos = next;
    }
    // GNU libgcc's `__register_frame` scans until a 4-byte zero terminator; require one inside
    // the committed RO segment so the unwinder can never read past mapped memory.
    #[cfg(not(target_vendor = "apple"))]
    if !terminated { return Err(invalid()); }
    #[cfg(target_vendor = "apple")]
    let _ = terminated;
    Ok(())
}

/// A linked segment before its bytes arrive. EH descriptors carry no bytes.
#[derive(Clone, Copy)]
pub struct Segment {
    pub address: usize,
    pub size: usize,
    pub protection: u8,
    pub bytes: usize,
}

#[cfg(target_os = "ios")]
fn ios_alias(base: usize, len: usize) -> io::Result<usize> {
    unsafe extern "C" {
        static mach_task_self_: u32;
        fn vm_remap(task: u32, dst: *mut usize, size: usize, mask: usize, flags: i32,
            source: u32, address: usize, copy: i32, current: *mut i32, maximum: *mut i32,
            inheritance: u32) -> i32;
    }
    let (mut alias, mut current, mut maximum) = (0, 0, 0);
    // SAFETY: share this task's anonymous RW mapping without copying. Only the
    // original view becomes executable, once, under the debugger's JIT policy.
    unsafe {
        let task = mach_task_self_;
        let kr = vm_remap(task, &mut alias, len, 0, 1 /* VM_FLAGS_ANYWHERE */, task,
            base, 0, &mut current, &mut maximum, 2 /* VM_INHERIT_NONE */);
        if kr != 0 { return Err(io::Error::other(format!("vm_remap: {kr}"))); }
        if current != 3 || libc::mprotect(base as *mut _, len, 5) != 0 {
            let error = if current != 3 { invalid() } else { io::Error::last_os_error() };
            libc::munmap(alias as *mut _, len);
            return Err(error);
        }
    }
    Ok(alias)
}

#[cfg(target_os = "ios")]
unsafe fn ios_data_view(src: usize, mut dst: usize, len: usize, protection: u8) -> io::Result<()> {
    unsafe extern "C" {
        static mach_task_self_: u32;
        fn vm_remap_new(task: u32, dst: *mut usize, size: usize, mask: usize, flags: i32,
            source: u32, address: usize, copy: i32, current: *mut i32, maximum: *mut i32,
            inheritance: u32) -> i32;
    }
    // SAFETY: caller owns both page-aligned ranges. Replace only unpublished
    // RX pages with a non-executable view of the same RW backing. Unlike
    // vm_remap, vm_remap_new accepts requested current and maximum protections.
    let requested = i32::from(protection);
    let (mut current, mut maximum) = (requested, requested);
    let kr = unsafe {
        let task = mach_task_self_;
        vm_remap_new(task, &mut dst, len, 0, 0x4000 /* VM_FLAGS_FIXED | VM_FLAGS_OVERWRITE */,
            task, src, 0, &mut current, &mut maximum, 2 /* VM_INHERIT_NONE */)
    };
    if kr != 0 { return Err(io::Error::other(format!("vm_remap_new: {kr}"))); }
    if current != requested { return Err(invalid()); }
    Ok(())
}

#[cfg(target_os = "macos")]
struct RestoreJit;
#[cfg(target_os = "macos")]
impl Drop for RestoreJit {
    fn drop(&mut self) {
        // SAFETY: balances the current thread's write window even on read failure.
        unsafe { write_protect(true); }
    }
}

impl CodeArena {
    /// Reserve `len` bytes of address space (no memory is committed until a batch lands).
    pub fn reserve(len: usize) -> io::Result<Self> {
        if len == 0 || !len.is_multiple_of(page_size()?) { return Err(invalid()); }
        #[cfg(unix)]
        let raw = {
            // SAFETY: anonymous private mapping with no borrowed memory.
            let p = unsafe { libc::mmap(std::ptr::null_mut(), len, reserve_protection(), flags(), -1, 0) };
            if p == libc::MAP_FAILED { return Err(io::Error::last_os_error()); }
            p.cast::<c_void>()
        };
        #[cfg(windows)]
        let raw = {
            use windows_sys::Win32::System::{
                LibraryLoader::GetModuleHandleW,
                Memory::{VirtualAlloc, MEM_RESERVE, PAGE_NOACCESS},
            };
            // COFF x86-64 JITLink resolves PCRel32 / RIP-relative fixups directly to the
            // executable image without synthesizing >2 GiB stubs; reserve within ±1.5 GiB
            // of the image base when possible so every hot patch stays within 32-bit range.
            let mut p: *mut c_void = std::ptr::null_mut();
            let image = unsafe { GetModuleHandleW(std::ptr::null()) } as usize;
            const GRAN: usize = 64 * 1024;
            const STEP: usize = 64 * 1024 * 1024;
            const MAX_DELTA: usize = 1536 * 1024 * 1024;
            if image != 0 {
                let mut delta = STEP;
                while delta <= MAX_DELTA && p.is_null() {
                    for candidate in [image.checked_add(delta), image.checked_sub(delta + len)] {
                        let Some(addr) = candidate.map(|a| a & !(GRAN - 1)) else { continue };
                        if addr == 0 { continue; }
                        // SAFETY: probing a 64 KiB-aligned address for anonymous reservation.
                        let got = unsafe { VirtualAlloc(addr as *const _, len, MEM_RESERVE, PAGE_NOACCESS) };
                        if !got.is_null() { p = got; break; }
                    }
                    delta += STEP;
                }
            }
            if p.is_null() {
                // SAFETY: anonymous address space reservation with no borrowed memory.
                p = unsafe { VirtualAlloc(std::ptr::null(), len, MEM_RESERVE, PAGE_NOACCESS) };
            }
            if p.is_null() { return Err(io::Error::last_os_error()); }
            p.cast::<c_void>()
        };
        #[cfg(target_os = "ios")]
        let writable = ios_alias(raw as usize, len).inspect_err(|_| {
            // SAFETY: reservation has not escaped.
            unsafe { libc::munmap(raw.cast(), len); }
        })?;
        Ok(Self { base: NonNull::new(raw).expect("reserve returned null"), len, used: 0,
            #[cfg(target_os = "ios")]
            writable,
        })
    }
    pub fn address(&self) -> usize { self.base.as_ptr() as usize }
    pub fn len(&self) -> usize { self.len }
    pub fn is_empty(&self) -> bool { self.len == 0 }
    /// Bytes still free at the end of the arena.
    pub fn remaining(&self) -> usize { self.len - self.used }

    /// Install one linked batch. Memory segments (`protection` in `1 | 3 | 5`) must be page
    /// aligned, lie in the unused tail of the arena without overlapping, and `entry` must point
    /// into executable content. Optional `SEG_EH_FRAME` descriptors (empty `content`) name
    /// relocated DWARF `.eh_frame` ranges inside read-only segments of this batch and are
    /// registered with the platform unwinder once the pages are sealed.
    ///
    /// On macOS, RW/RO data segments are remapped with plain non-`MAP_JIT` anonymous `mmap`
    /// (`MAP_FIXED`) so Apple Silicon hardware W^X (`pthread_jit_write_protect_np`) only ever
    /// governs RX code pages and never interferes with cross-thread writes to data pages.
    pub fn commit(&mut self, segments: Vec<lith_abi::HotSegment<'_>>, entry: usize) -> io::Result<CodeBatch> {
        let mut segments = segments;
        segments.sort_by_key(|s| s.address);
        let layout: Vec<_> = segments.iter().map(|s| Segment {
            address: s.address, size: s.size, protection: s.protection, bytes: s.content.len(),
        }).collect();
        self.install(&layout, entry, Some(&segments), |_| unreachable!())
    }

    /// Fill each initialized memory range in order. None requests verification
    /// of the stream terminator before sealing or registering any unwind info.
    pub fn receive(&mut self, layout: &[Segment], entry: usize,
        fill: impl FnMut(Option<&mut [u8]>) -> io::Result<()>) -> io::Result<CodeBatch> {
        let mut batch = self.install(layout, entry, None, fill)?;
        let mut tables = [[].as_slice(); DWARF_SECTIONS];
        for s in layout {
            let Some(i) = dwarf_section(s.protection) else { continue };
            // SAFETY: install checked that the range lies in a data segment of this batch, which it sealed; an executor
            // arena is never unmapped.
            tables[i] = unsafe { std::slice::from_raw_parts(s.address as *const u8, s.size) };
            if i + 1 == DWARF_SECTIONS {
                batch.dwarf.push(tables);
            }
        }
        Ok(batch)
    }

    fn install(&mut self, layout: &[Segment], entry: usize,
        local: Option<&[lith_abi::HotSegment<'_>]>,
        mut fill: impl FnMut(Option<&mut [u8]>) -> io::Result<()>) -> io::Result<CodeBatch> {
        let base = self.address();
        let page = page_size()?;
        // Filtered on each pass: a `Vec` of these would put its grow routine among the units every program links.
        let eh_frames = || layout.iter().enumerate().filter(|(_, s)| s.protection == lith_abi::SEG_EH_FRAME);
        let mem_segments = || layout.iter().enumerate()
            .filter(|(_, s)| s.protection != lith_abi::SEG_EH_FRAME && dwarf_section(s.protection).is_none());
        let dwarf = || layout.iter().filter_map(|s| dwarf_section(s.protection).map(|i| (i, s)));
        let mut last = self.used;
        let mut executable = false;
        for (_, s) in mem_segments() {
            let offset = s.address.checked_sub(base).ok_or_else(invalid)?;
            let end = offset.checked_add(s.size).ok_or_else(invalid)?;
            if offset % page != 0 || offset < last || end > self.len || s.size == 0 ||
                s.bytes > s.size || !matches!(s.protection, 1 | 3 | 5) {
                return Err(invalid());
            }
            last = end;
            executable |= s.protection == 5 && entry.checked_sub(s.address).is_some_and(|n| n < s.bytes);
        }
        if !executable { return Err(invalid()); }
        for (_, eh) in eh_frames() {
            if eh.bytes != 0 || eh.size < 4 { return Err(invalid()); }
            let end = eh.address.checked_add(eh.size).ok_or_else(invalid)?;
            let (i, owner) = mem_segments().find(|(_, s)| {
                s.protection != 5 && eh.address >= s.address && end <= s.address + s.size
            }).ok_or_else(invalid)?;
            if let Some(src) = local {
                validate_eh_frame(src[i].content, eh.address - owner.address, eh.size)?;
            }
        }
        // Each object's sections come together and in order, inside a data segment.
        let mut next = 0;
        for (i, d) in dwarf() {
            let end = d.address.checked_add(d.size).ok_or_else(invalid)?;
            if i != next || d.bytes != 0 || !mem_segments().any(|(_, s)| {
                s.protection == 1 && d.address >= s.address && end <= s.address + s.size
            }) {
                return Err(invalid());
            }
            next = (i + 1) % DWARF_SECTIONS;
        }
        if next != 0 { return Err(invalid()); }
        let new_used = last.div_ceil(page) * page;
        // Consume the entire span before the first fallible write. A truncated
        // or unauthenticated batch can never supply a later zero-fill tail.
        #[cfg(target_os = "macos")]
        let previous = self.used;
        self.used = new_used;
        // SAFETY: disjoint ranges wholly inside the unused reservation, checked
        // above. No slice escapes fill. Published generations remain untouched.
        unsafe {
            #[cfg(target_os = "macos")]
            {
                // Seal any unused gap pages in [self.used, new_used) with a non-MAP_JIT
                // PROT_NONE guard mapping (XNU forbids mprotect on MAP_JIT pages with EACCES).
                let mut cursor = previous;
                for (_, s) in mem_segments() {
                    let seg_off = s.address - base;
                    if seg_off > cursor {
                        let gap = self.base.as_ptr().cast::<u8>().add(cursor);
                        if libc::mmap(gap.cast(), seg_off - cursor, libc::PROT_NONE,
                            libc::MAP_PRIVATE | libc::MAP_ANON | libc::MAP_FIXED, -1, 0) == libc::MAP_FAILED {
                            return Err(io::Error::last_os_error());
                        }
                    }
                    cursor = (seg_off + s.size).div_ceil(page) * page;
                }
                if new_used > cursor {
                    let gap = self.base.as_ptr().cast::<u8>().add(cursor);
                    if libc::mmap(gap.cast(), new_used - cursor, libc::PROT_NONE,
                        libc::MAP_PRIVATE | libc::MAP_ANON | libc::MAP_FIXED, -1, 0) == libc::MAP_FAILED {
                        return Err(io::Error::last_os_error());
                    }
                }
            }
            for (i, s) in mem_segments() {
                let len = s.size.div_ceil(page) * page;
                #[cfg(not(target_os = "ios"))]
                let dst = s.address as *mut c_void;
                #[cfg(target_os = "macos")]
                if s.protection != 5 {
                    // Data must be writable from other threads, independent of JIT policy.
                    if libc::mmap(dst.cast(), len, 3, libc::MAP_PRIVATE | libc::MAP_ANON | libc::MAP_FIXED,
                        -1, 0) == libc::MAP_FAILED { return Err(io::Error::last_os_error()); }
                }
                #[cfg(all(unix, not(any(target_os = "macos", target_os = "ios"))))]
                if libc::mprotect(dst.cast(), len, 3) != 0 { return Err(io::Error::last_os_error()); }
                #[cfg(windows)]
                {
                    use windows_sys::Win32::System::Memory::{VirtualAlloc, MEM_COMMIT, PAGE_READWRITE};
                    if VirtualAlloc(dst, len, MEM_COMMIT, PAGE_READWRITE).is_null() {
                        return Err(io::Error::last_os_error());
                    }
                }
                #[cfg(target_os = "ios")]
                let dst = {
                    let alias = self.writable + (s.address - base);
                    if s.protection != 5 { ios_data_view(alias, s.address, len, s.protection)?; }
                    alias as *mut c_void
                };
                #[cfg(target_os = "macos")]
                let _restore = (s.protection == 5).then(|| {
                    write_protect(false);
                    RestoreJit
                });
                let bytes = std::slice::from_raw_parts_mut(dst.cast::<u8>(), s.bytes);
                if let Some(src) = local { bytes.copy_from_slice(src[i].content); }
                else { fill(Some(bytes))?; }
            }
            if local.is_none() {
                fill(None)?;
                for (_, eh) in eh_frames() {
                    let data = std::slice::from_raw_parts(eh.address as *const u8, eh.size);
                    validate_eh_frame(data, 0, eh.size)?;
                }
            }
            for (_, s) in mem_segments() {
                if s.protection == 5 { flush(s.address as *mut u8, s.bytes); }
                // On macOS, RX code pages stay in MAP_JIT (hardware W^X via RestoreJit /
                // pthread_jit_write_protect_np); XNU rejects mprotect on MAP_JIT with EACCES.
                // RO data segments were remapped with non-MAP_JIT MAP_FIXED above, so sealing
                // them to PROT_READ succeeds.
                #[cfg(all(unix, not(target_os = "ios")))]
                if s.protection != 3 && !(cfg!(target_os = "macos") && s.protection == 5) {
                    let len = s.size.div_ceil(page) * page;
                    if libc::mprotect(s.address as *mut _, len, i32::from(s.protection)) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
                #[cfg(windows)]
                if s.protection != 3 {
                    use windows_sys::Win32::System::Memory::{VirtualProtect, PAGE_EXECUTE_READ, PAGE_READONLY};
                    let len = s.size.div_ceil(page) * page;
                    let prot = if s.protection == 5 { PAGE_EXECUTE_READ } else { PAGE_READONLY };
                    let mut old = 0u32;
                    if VirtualProtect(s.address as *const _, len, prot, &mut old) == 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
            }
            for (_, eh) in eh_frames() {
                register_eh_frame(eh.address as *const u8, eh.size);
            }
        }
        Ok(CodeBatch { entry, dwarf: Vec::new() })
    }
}

// SAFETY: the arena's address range is owned by the executor thread that commits into it;
// all writes require exclusive access to the uncommitted tail.
unsafe impl Send for CodeArena {}

#[cfg(unix)]
fn flags() -> i32 {
    let flags = libc::MAP_PRIVATE | libc::MAP_ANON;
    #[cfg(target_os = "macos")]
    let flags = flags | libc::MAP_JIT;
    #[cfg(not(target_vendor = "apple"))]
    let flags = flags | libc::MAP_NORESERVE;
    flags
}
/// Linux reserves address space only; a commit makes its span writable. MAP_JIT needs
/// RWX at creation and uses per-thread hardware W^X on Apple Silicon (XNU rejects mprotect on MAP_JIT).
#[cfg(unix)]
fn reserve_protection() -> i32 {
    #[cfg(target_os = "macos")]
    let prot = libc::PROT_READ | libc::PROT_WRITE | libc::PROT_EXEC;
    #[cfg(target_os = "ios")]
    let prot = libc::PROT_READ | libc::PROT_WRITE;
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let prot = libc::PROT_NONE;
    prot
}
#[cfg(target_os = "macos")]
unsafe fn write_protect(enabled: bool) {
    #[cfg(target_arch = "aarch64")]
    unsafe {
        unsafe extern "C" { fn pthread_jit_write_protect_np(enabled: i32); }
        pthread_jit_write_protect_np(i32::from(enabled));
    }
    #[cfg(not(target_arch = "aarch64"))]
    let _ = enabled;
}
unsafe fn register_eh_frame(start: *const u8, size: usize) {
    #[cfg(windows)]
    {
        // Windows MSVC uses SEH (.pdata), not DWARF .eh_frame / __register_frame.
        let _ = (start, size);
    }
    #[cfg(unix)]
    {
        unsafe extern "C" { fn __register_frame(fde: *const u8); }
        // SAFETY: install validated and sealed the complete unwind range.
        unsafe { visit_eh_frames(start, size, |frame| __register_frame(frame)); }
    }
}

// Use the same platform-specific granularity for registration and removal.
#[cfg(unix)]
unsafe fn visit_eh_frames(start: *const u8, size: usize, mut visit: impl FnMut(*const u8)) {
    #[cfg(target_vendor = "apple")]
    unsafe {
        // Apple libunwind registers one FDE per `__register_frame` call; skip CIE records
        // (CIE ID == 0) and stop at the 0-length terminator or end of the validated range.
        let mut pos = 0usize;
        while pos + 4 <= size {
            let len = u32::from_ne_bytes(std::ptr::read_unaligned(start.add(pos).cast()));
            if len == 0 { break; }
            let (next, is_fde) = if len == u32::MAX {
                if pos + 20 > size { break; }
                let len64 = u64::from_ne_bytes(std::ptr::read_unaligned(start.add(pos + 4).cast())) as usize;
                let cie_id = u64::from_ne_bytes(std::ptr::read_unaligned(start.add(pos + 12).cast()));
                (pos + 12 + len64, cie_id != 0)
            } else {
                let cie_id = u32::from_ne_bytes(std::ptr::read_unaligned(start.add(pos + 4).cast()));
                (pos + 4 + len as usize, cie_id != 0)
            };
            if next > size { break; }
            if is_fde {
                visit(start.add(pos));
            }
            pos = next;
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        // GNU libgcc registers an entire null-terminated `.eh_frame` section in one call.
        let _ = size;
        visit(start);
    }
}
unsafe fn flush(start: *mut u8, len: usize) {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::{Diagnostics::Debug::FlushInstructionCache, Threading::GetCurrentProcess};
        let _ = FlushInstructionCache(GetCurrentProcess(), start.cast(), len);
    }
    #[cfg(target_vendor = "apple")]
    unsafe {
        unsafe extern "C" { fn sys_icache_invalidate(start: *mut u8, len: usize); }
        sys_icache_invalidate(start, len);
    }
    #[cfg(all(unix, not(target_vendor = "apple"), target_arch = "aarch64"))]
    unsafe {
        unsafe extern "C" { fn __clear_cache(start: *mut u8, end: *mut u8); }
        __clear_cache(start, start.add(len));
    }
    #[cfg(all(unix, not(target_vendor = "apple"), not(target_arch = "aarch64")))]
    let _ = (start, len);
}

/// Private synchronous evaluation never publishes a slot. Its code can
/// be reclaimed once the owning session has left its last evaluation.
#[cfg(any(lith_inspect, test))]
pub struct EvalArena {
    arena: CodeArena,
    #[cfg(unix)]
    registrations: Vec<(usize, usize)>,
}

#[cfg(any(lith_inspect, test))]
impl EvalArena {
    pub fn reserve(len: usize) -> io::Result<Self> {
        Ok(Self {
            arena: CodeArena::reserve(len)?,
            #[cfg(unix)]
            registrations: Vec::new(),
        })
    }

    pub fn address(&self) -> usize { self.arena.address() }
    pub fn len(&self) -> usize { self.arena.len() }
    pub fn is_empty(&self) -> bool { self.arena.is_empty() }
    pub fn remaining(&self) -> usize { self.arena.remaining() }

    /// # Safety
    /// The caller must finish every invocation before dropping the arena.
    /// No generated address may be published to another owner.
    pub unsafe fn commit(&mut self, segments: Vec<lith_abi::HotSegment<'_>>, entry: usize) -> io::Result<CodeBatch> {
        // The permanent installer validates and registers entire ranges.
        // Publish their ownership only after it has succeeded.
        #[cfg(unix)]
        let frames = {
            let mut frames: Vec<_> = segments.iter().filter(|s| s.protection == lith_abi::SEG_EH_FRAME)
                .map(|s| (s.address, s.size)).collect();
            frames.sort_unstable();
            frames
        };
        let batch = self.arena.commit(segments, entry)?;
        #[cfg(unix)]
        self.registrations.extend(frames);
        Ok(batch)
    }
}

#[cfg(any(lith_inspect, test))]
impl Drop for EvalArena {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            unsafe extern "C" { fn __deregister_frame(fde: *const u8); }
            // SAFETY: exclusive session ownership, with the validated FDE bytes
            // kept mapped through the last matching deregistration.
            unsafe {
                for &(address, size) in self.registrations.iter().rev() {
                    visit_eh_frames(address as *const u8, size, |frame| __deregister_frame(frame));
                }
                #[cfg(target_os = "ios")]
                libc::munmap(self.arena.writable as *mut _, self.arena.len);
                libc::munmap(self.arena.base.as_ptr(), self.arena.len);
            }
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Memory::{VirtualFree, MEM_RELEASE};
            // SAFETY: exclusive session ownership; VirtualFree(base, 0, MEM_RELEASE)
            // releases the entire VirtualAlloc reservation and all committed pages.
            unsafe {
                let _ = VirtualFree(self.arena.base.as_ptr(), 0, MEM_RELEASE);
            }
        }
    }
}

#[test]
#[cfg(target_os = "linux")]
fn eval_sessions_release_reserved_pages() {
    // Another test thread may map a released range before it is queried, so the queries run in a process of their own.
    const CHILD: &str = "LITH_TEST_RESERVED_PAGES_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "jit_exec::eval_sessions_release_reserved_pages", "--test-threads=1"])
            .env(CHILD, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(child.status.success() && stdout.contains("1 passed"), "{stdout}{}", String::from_utf8_lossy(&child.stderr));
        return;
    }
    let page = page_size().unwrap();
    for _ in 0..16 {
        let arena = EvalArena::reserve(16 << 20).unwrap();
        let addr = (arena.address() + page * 1024) as *mut _;
        let mut state = 0;
        // SAFETY: a single page query never dereferences the queried address.
        assert_eq!(unsafe { libc::mincore(addr, page, &mut state) }, 0);
        drop(arena);
        assert_eq!(unsafe { libc::mincore(addr, page, &mut state) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ENOMEM));
    }
}

impl CodeBatch {
    /// The debug sections of each object of a batch that `receive` committed.
    pub fn dwarf(&self) -> &[ObjectDwarf] { &self.dwarf }
    pub fn entry(&self) -> *const u8 { self.entry as *const u8 }

    /// # Safety
    /// The batch must originate from the trusted compiler on the authenticated
    /// channel. Entry must implement the patch ABI for the idle main isolate.
    /// Returns the patch's acknowledgement (lith_abi::HOT_APPLIED or a HOT_ABORTED_* code).
    pub unsafe fn apply(&self, iso: *mut lith_abi::Isolate) -> u64 {
        let apply: extern "C" fn(*mut lith_abi::Isolate) -> u32 =
            unsafe { std::mem::transmute(self.entry()) };
        u64::from(apply(iso))
    }
}

/// # Safety
/// The dev main supplied this static table and its process-lifetime name slices.
pub unsafe fn symbols(table: *const lith_abi::HotTable) -> Vec<(Vec<u8>, usize)> {
    let table = unsafe { &*table };
    if table.count == 0 { return Vec::new(); }
    let rows = unsafe { std::slice::from_raw_parts(table.symbols, table.count as usize) };
    rows.iter().map(|row| {
        let name = unsafe { std::slice::from_raw_parts(row.name, row.name_len as usize) };
        (name.to_vec(), row.address as usize)
    }).collect()
}

#[cfg(test)]
mod tests {
    /// Neither end of the new connection may survive a child exec.
    /// Socket descriptors, valid or otherwise, are never accepted as endpoints.
    #[cfg(unix)]
    #[test]
    fn hot_socket_tcp_is_close_on_exec_and_never_adopts_an_inherited_descriptor() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};
        use std::os::fd::AsRawFd;

        fn cloexec(fd: i32) -> bool {
            // SAFETY: F_GETFD reads flags on a socket owned by this test.
            unsafe { libc::fcntl(fd, libc::F_GETFD) & libc::FD_CLOEXEC != 0 }
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let mut server = listener.accept().unwrap().0;
        assert!(cloexec(server.as_raw_fd()));
        assert!(cloexec(client.as_raw_fd()));
        assert!(cloexec(listener.as_raw_fd()));
        {
            use lith_dev_transport::transport::Endpoint;
            let (dgram, _peer) = std::os::unix::net::UnixDatagram::pair().unwrap();
            let (unix, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
            let (pipe, _write) = std::io::pipe().unwrap();
            for fd in [pipe.as_raw_fd(), dgram.as_raw_fd(), unix.as_raw_fd(), client.as_raw_fd(), listener.as_raw_fd(), -1] {
                for addr in [fd.to_string(), format!("tcp://{fd}"), format!("fd://{fd}")] {
                    assert!(Endpoint::parse(&addr, &"03".repeat(32)).is_err());
                }
                if fd >= 0 { assert!(cloexec(fd), "refused descriptor stays open with unchanged flags"); }
            }
        }
        server.write_all(b"ping").unwrap();
        let mut buf = [0u8; 4];
        client.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"ping");
    }

    use super::*;

    #[cfg(target_os = "macos")]
    fn macos_region_info(addr: usize) -> (u64, u64, i32, u16) {
        #[repr(C, packed(4))]
        #[derive(Default)]
        struct VmRegionSubmapInfo64 {
            protection: i32,
            max_protection: i32,
            inheritance: u32,
            offset: u64,
            user_tag: u32,
            pages_resident: u32,
            pages_shared_now_private: u32,
            pages_swapped_out: u32,
            pages_dirtied: u32,
            ref_count: u32,
            shadow_depth: u16,
            external_pager: u8,
            share_mode: u8,
            is_submap: i32,
            behavior: i32,
            object_id: u32,
            user_wired_count: u16,
            flags: u16,
            pages_reusable: u32,
            object_id_full: u64,
        }
        const VM_REGION_SUBMAP_INFO_COUNT_64: u32 =
            (std::mem::size_of::<VmRegionSubmapInfo64>() / std::mem::size_of::<i32>()) as u32;
        unsafe extern "C" {
            static mach_task_self_: u32;
            fn mach_vm_region_recurse(
                target_task: u32,
                address: *mut u64,
                size: *mut u64,
                nesting_depth: *mut u32,
                info: *mut VmRegionSubmapInfo64,
                info_cnt: *mut u32,
            ) -> i32;
        }
        let mut a = addr as u64;
        let mut sz = 0u64;
        let mut depth = 1u32;
        let mut info = VmRegionSubmapInfo64::default();
        let mut count = VM_REGION_SUBMAP_INFO_COUNT_64;
        // SAFETY: querying the current task's VM map for a live mapped address.
        let kr = unsafe { mach_vm_region_recurse(mach_task_self_, &mut a, &mut sz, &mut depth, &mut info, &mut count) };
        assert_eq!(kr, 0, "mach_vm_region_recurse failed: {kr}");
        (a, sz, info.protection, info.flags)
    }

    /// Whether the page at `address`, mapped with `protection`, is of a `MAP_JIT` mapping. The kernel says so in the region's
    /// flags from macOS 26 on; before, those bytes are padding and read as zero. A mapping made here with `MAP_JIT` tells which
    /// kernel this is. An older one is asked by what it does: it refuses to change the protection of a `MAP_JIT` page.
    #[cfg(target_os = "macos")]
    fn mapped_with_jit(address: usize, page: usize, protection: i32) -> bool {
        const VM_REGION_FLAG_JIT_ENABLED: u16 = 0x1;
        // SAFETY: a new private mapping, unmapped again below.
        let known = unsafe { libc::mmap(std::ptr::null_mut(), page, reserve_protection(), flags(), -1, 0) };
        assert_ne!(known, libc::MAP_FAILED, "a MAP_JIT page: {}", io::Error::last_os_error());
        let reported = macos_region_info(known as usize).3 & VM_REGION_FLAG_JIT_ENABLED != 0;
        // SAFETY: the mapping made above.
        assert_eq!(unsafe { libc::munmap(known, page) }, 0);
        if reported {
            return macos_region_info(address).3 & VM_REGION_FLAG_JIT_ENABLED != 0;
        }
        // SAFETY: a live page of the arena under test, which no thread runs or writes now; a change that succeeds is undone.
        unsafe {
            if libc::mprotect(address as *mut _, page, libc::PROT_READ) == 0 {
                assert_eq!(libc::mprotect(address as *mut _, page, protection), 0);
                return false;
            }
        }
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::EACCES));
        true
    }

    #[test]
    fn jit_exec_commits_and_executes() {
        #[cfg(target_arch = "aarch64")]
        let bytes = [0x40, 0x05, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6]; // mov w0,42; ret
        #[cfg(target_arch = "x86_64")]
        let bytes = [0xb8, 42, 0, 0, 0, 0xc3]; // mov eax,42; ret
        let page = page_size().unwrap();
        let mut arena = CodeArena::reserve(8 * page).unwrap();
        let address = arena.address();
        let segment = |address, protection| lith_abi::HotSegment { address, protection, size: page, content: &bytes };
        let batch = arena.commit(vec![segment(address + page, 3), segment(address, 5)], address).unwrap();
        // SAFETY: the test bytes implement this exact ABI and the arena keeps them mapped.
        let value = unsafe { std::mem::transmute::<*const u8, extern "C" fn() -> u32>(batch.entry())() };
        assert_eq!(value, 42);
        // The patch entry's return value is the acknowledgement the executor forwards.
        // SAFETY: the code ignores its isolate argument.
        assert_eq!(unsafe { batch.apply(std::ptr::null_mut()) }, 42);
        assert_eq!(arena.remaining(), 6 * page);
        // Committed pages are never reused; the next batch goes after them.
        assert!(arena.commit(vec![segment(address + page, 5)], address + page).is_err());
        let next = arena.commit(vec![segment(address + 3 * page, 5)], address + 3 * page).unwrap();
        // SAFETY: as above.
        assert_eq!(unsafe { next.apply(std::ptr::null_mut()) }, 42);
        assert_eq!(arena.remaining(), 4 * page);
        let free = address + 4 * page;
        for (at, protection) in [(free, 7), (free, 3), (free + 1, 5), (address + 8 * page, 5)] {
            assert!(arena.commit(vec![segment(at, protection)], free).is_err());
        }
        assert_eq!(arena.remaining(), 4 * page, "a refused batch leaves the arena as it was");
        assert!(CodeArena::reserve(0).is_err());
    }

    #[test]
    fn streamed_bytes_land_in_the_final_pages_and_failed_pages_are_never_reused() {
        let page = page_size().unwrap();
        let mut arena = CodeArena::reserve(3 * page).unwrap();
        let base = arena.address();
        let segment = |address| Segment { address, size: page, protection: 5, bytes: 4 };
        let mut phases = 0;
        let result = arena.receive(&[segment(base)], base, |range| {
            phases += 1;
            let Some(dst) = range else { return Err(invalid()); };
            #[cfg(not(target_os = "ios"))]
            assert_eq!(dst.as_ptr() as usize, base);
            dst.copy_from_slice(&[1, 2, 3, 4]);
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(phases, 2);
        assert_eq!(arena.remaining(), 2 * page);
        for bad in [vec![segment(base)], vec![segment(base + page), segment(base + page)],
            vec![segment(base + 2 * page), segment(base + page)]] {
            assert!(arena.receive(&bad, bad[0].address, |_| panic!("invalid layout reached reader")).is_err());
        }
        let entry = base + page;
        let batch = arena.receive(&[segment(entry)], entry, |range| {
            if let Some(dst) = range { dst.copy_from_slice(&[5, 6, 7, 8]); }
            Ok(())
        }).unwrap();
        // SAFETY: the committed RX page includes four initialized bytes and a zero tail.
        assert_eq!(unsafe { std::slice::from_raw_parts(batch.entry(), 5) }, &[5, 6, 7, 8, 0]);
    }

    /// RW/RO data segments live in plain non-MAP_JIT anonymous mappings physically
    /// distinct from the MAP_JIT RX code mapping, so Apple Silicon per-thread W^X never blocks
    /// cross-thread writes to committed RW data while RX code runs cleanly across threads and batches.
    #[test]
    fn committed_data_is_writable_from_another_thread_and_code_runs_there() {
        #[cfg(target_arch = "aarch64")]
        const BYTES: &[u8] = &[0x40, 0x05, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6]; // mov w0,42; ret
        #[cfg(target_arch = "x86_64")]
        const BYTES: &[u8] = &[0xb8, 42, 0, 0, 0, 0xc3]; // mov eax,42; ret
        let page = page_size().unwrap();
        let mut arena = CodeArena::reserve(6 * page).unwrap();
        let base = arena.address();
        let segment = |address, protection, content: &'static [u8]| lith_abi::HotSegment { address, protection, size: page, content };
        let batch = arena.commit(vec![segment(base, 5, BYTES), segment(base + page, 3, &[1, 2, 3, 4]), segment(base + 2 * page, 1, &[9])], base).unwrap();
        #[cfg(target_os = "macos")]
        {
            let (rx_base, rx_sz, rx_prot, _) = macos_region_info(base);
            let (rw_base, rw_sz, rw_prot, _) = macos_region_info(base + page);
            let (ro_base, ro_sz, ro_prot, _) = macos_region_info(base + 2 * page);
            // On macOS Apple Silicon, XNU forbids mprotect on MAP_JIT pages (EACCES), so the
            // Mach VM region protection stays RWX (7) while hardware APRR (pthread_jit_write_protect_np)
            // enforces per-thread W^X.
            assert_eq!((rx_base as usize, rx_sz as usize, rx_prot), (base, page, 7));
            assert_eq!((rw_base as usize, rw_sz as usize, rw_prot), (base + page, page, 3));
            assert_eq!((ro_base as usize, ro_sz as usize, ro_prot), (base + 2 * page, page, 1));
            assert!(mapped_with_jit(base, page, 7), "RX code page must remain MAP_JIT");
            assert!(!mapped_with_jit(base + page, page, 3), "RW data page must be plain non-MAP_JIT mmap");
            assert!(!mapped_with_jit(base + 2 * page, page, 1), "RO data page must be plain non-MAP_JIT mmap");
        }
        let (entry, data) = (batch.entry() as usize, base + page);
        std::thread::spawn(move || {
            // SAFETY: `data` is the sealed plain RW page of `batch`, alive for the rest of the process.
            unsafe {
                #[cfg(target_os = "macos")]
                write_protect(true);
                assert_eq!(std::ptr::read_volatile(data as *const u8), 1);
                std::ptr::write_volatile((data + 1) as *mut u8, 77);
                assert_eq!(std::mem::transmute::<usize, extern "C" fn() -> u32>(entry)(), 42);
            }
        }).join().unwrap();
        // SAFETY: as above; the writer thread has finished.
        assert_eq!(unsafe { std::ptr::read_volatile((data + 1) as *const u8) }, 77);

        // Verify a second batch in the remaining tail also gets separated MAP_JIT RX + plain RW.
        let batch2 = arena.commit(vec![segment(base + 3 * page, 5, BYTES), segment(base + 4 * page, 3, &[5])], base + 3 * page).unwrap();
        #[cfg(target_os = "macos")]
        {
            assert_eq!(macos_region_info(base + 3 * page).2, 7);
            assert!(mapped_with_jit(base + 3 * page, page, 7));
            assert_eq!(macos_region_info(base + 4 * page).2, 3);
            assert!(!mapped_with_jit(base + 4 * page, page, 3));
        }
        assert_eq!(unsafe { std::mem::transmute::<*const u8, extern "C" fn() -> u32>(batch2.entry())() }, 42);
    }

    /// A batch carrying a relocated DWARF `.eh_frame` range inside an RO segment
    /// registers its unwind info with `__register_frame` so Rust `catch_unwind` unwinds
    /// cleanly across the JIT-compiled frame on both macOS (libunwind) and Linux (libgcc).
    #[cfg(unix)]
    #[test]
    fn eh_frame_registration_unwinds_through_jit_frame() {
        #[cfg(target_arch = "aarch64")]
        const CODE: &[u8] = &[
            0xfd, 0x7b, 0xbf, 0xa9, // stp x29, x30, [sp, #-16]!
            0xfd, 0x03, 0x00, 0x91, // mov x29, sp
            0x00, 0x00, 0x3f, 0xd6, // blr x0
            0x40, 0x05, 0x80, 0x52, // mov w0, #42
            0xfd, 0x7b, 0xc1, 0xa8, // ldp x29, x30, [sp], #16
            0xc0, 0x03, 0x5f, 0xd6, // ret
        ];
        #[cfg(target_arch = "x86_64")]
        const CODE: &[u8] = &[
            0x55,                         // push rbp
            0x48, 0x89, 0xe5,             // mov rbp, rsp
            0xff, 0xd7,                   // call rdi
            0xb8, 42, 0, 0, 0,            // mov eax, 42
            0x5d,                         // pop rbp
            0xc3,                         // ret
        ];

        let page = page_size().unwrap();
        let mut owner = EvalArena::reserve(4 * page).unwrap();
        let arena = &mut owner.arena;
        let code_addr = arena.address();
        let ro_addr = code_addr + page;
        // Place dummy .rodata bytes before .eh_frame so we exercise sub-range registration!
        let eh_offset = 16usize;
        let eh_addr = ro_addr + eh_offset;

        let mut ro_bytes = vec![0xAAu8; eh_offset];
        #[cfg(target_arch = "aarch64")]
        {
            // DWARF32 CIE (24 bytes total: length=20)
            let cie: [u8; 24] = [
                20, 0, 0, 0,       // length = 20
                0, 0, 0, 0,        // CIE_id = 0
                1,                 // version = 1
                b'z', b'R', 0,     // augmentation = "zR"
                4,                 // code_alignment_factor = 4
                0x78,              // data_alignment_factor = -8 (SLEB128)
                30,                // return_address_register = x30 (LR)
                1,                 // augmentation data length = 1
                0x1b,              // FDE pointer encoding: DW_EH_PE_pcrel | DW_EH_PE_sdata4
                0x0c, 31, 0,       // DW_CFA_def_cfa: reg 31 (sp), offset 0
                0, 0, 0, 0,        // padding (DW_CFA_nop)
            ];
            ro_bytes.extend_from_slice(&cie);
            let fde_start = ro_bytes.len();
            let pc_begin_addr = ro_addr + fde_start + 8;
            let pc_rel = (code_addr as isize - pc_begin_addr as isize) as i32;
            let cie_ptr = (fde_start + 4 - eh_offset) as u32;
            // DWARF32 FDE (32 bytes total: length=28)
            ro_bytes.extend_from_slice(&28u32.to_le_bytes());
            ro_bytes.extend_from_slice(&cie_ptr.to_le_bytes());
            ro_bytes.extend_from_slice(&pc_rel.to_le_bytes());
            ro_bytes.extend_from_slice(&(CODE.len() as u32).to_le_bytes());
            ro_bytes.extend_from_slice(&[
                0,                 // augmentation data length = 0
                0x41,              // DW_CFA_advance_loc +1 (*4 = +4 bytes, after stp)
                0x0e, 16,          // DW_CFA_def_cfa_offset 16
                0x9e, 1,           // DW_CFA_offset x30, cfa - 8
                0x9d, 2,           // DW_CFA_offset x29, cfa - 16
                0x44,              // DW_CFA_advance_loc +4 (*4 = +16 bytes, after ldp)
                0x0e, 0,           // DW_CFA_def_cfa_offset 0
                0xde,              // DW_CFA_restore x30
                0xdd,              // DW_CFA_restore x29
                0, 0, 0,           // padding (DW_CFA_nop)
            ]);
            // 4-byte null terminator required by GNU libgcc
            ro_bytes.extend_from_slice(&0u32.to_le_bytes());
        }
        #[cfg(target_arch = "x86_64")]
        {
            // DWARF32 CIE (24 bytes total: length=20)
            let cie: [u8; 24] = [
                20, 0, 0, 0,       // length = 20
                0, 0, 0, 0,        // CIE_id = 0
                1,                 // version = 1
                b'z', b'R', 0,     // augmentation = "zR"
                1,                 // code_alignment_factor = 1
                0x78,              // data_alignment_factor = -8 (SLEB128)
                16,                // return_address_register = rip
                1,                 // augmentation data length = 1
                0x1b,              // DW_EH_PE_pcrel | DW_EH_PE_sdata4
                0x0c, 7, 8,        // DW_CFA_def_cfa: reg 7 (rsp), offset 8
                0x90, 1,           // DW_CFA_offset rip, cfa - 8
                0, 0,              // padding
            ];
            ro_bytes.extend_from_slice(&cie);
            let fde_start = ro_bytes.len();
            let pc_begin_addr = ro_addr + fde_start + 8;
            let pc_rel = (code_addr as isize - pc_begin_addr as isize) as i32;
            let cie_ptr = (fde_start + 4 - eh_offset) as u32;
            // DWARF32 FDE (32 bytes total: length=28)
            ro_bytes.extend_from_slice(&28u32.to_le_bytes());
            ro_bytes.extend_from_slice(&cie_ptr.to_le_bytes());
            ro_bytes.extend_from_slice(&pc_rel.to_le_bytes());
            ro_bytes.extend_from_slice(&(CODE.len() as u32).to_le_bytes());
            ro_bytes.extend_from_slice(&[
                0,                 // augmentation data length = 0
                0x41,              // DW_CFA_advance_loc +1 (after push rbp)
                0x0e, 16,          // DW_CFA_def_cfa_offset 16
                0x86, 2,           // DW_CFA_offset rbp, cfa - 16
                0x43,              // DW_CFA_advance_loc +3 (after mov rbp, rsp)
                0x0d, 6,           // DW_CFA_def_cfa_register rbp
                0x48,              // DW_CFA_advance_loc +8 (after pop rbp)
                0x0c, 7, 8,        // DW_CFA_def_cfa rsp, 8
                0, 0, 0,           // padding
            ]);
            ro_bytes.extend_from_slice(&0u32.to_le_bytes());
        }
        let eh_size = ro_bytes.len() - eh_offset;

        // Invalid SEG_EH_FRAME descriptors must be rejected without mutating the arena.
        assert!(arena.commit(vec![
            lith_abi::HotSegment { address: code_addr, size: page, protection: 5, content: CODE },
            lith_abi::HotSegment { address: ro_addr, size: page, protection: 1, content: &ro_bytes },
            lith_abi::HotSegment { address: code_addr, size: eh_size, protection: lith_abi::SEG_EH_FRAME, content: &[] },
        ], code_addr).is_err(), "SEG_EH_FRAME pointing to RX segment must be rejected");
        assert!(arena.commit(vec![
            lith_abi::HotSegment { address: code_addr, size: page, protection: 5, content: CODE },
            lith_abi::HotSegment { address: ro_addr, size: page, protection: 1, content: &ro_bytes },
            lith_abi::HotSegment { address: eh_addr, size: eh_size, protection: lith_abi::SEG_EH_FRAME, content: &[1] },
        ], code_addr).is_err(), "SEG_EH_FRAME with non-empty content must be rejected");
        assert!(arena.commit(vec![
            lith_abi::HotSegment { address: code_addr, size: page, protection: 5, content: CODE },
            lith_abi::HotSegment { address: ro_addr, size: page, protection: 1, content: &ro_bytes },
            lith_abi::HotSegment { address: eh_addr, size: 8, protection: lith_abi::SEG_EH_FRAME, content: &[] },
        ], code_addr).is_err(), "truncated SEG_EH_FRAME record must be rejected");
        // The debug sections of an object come whole, in order, inside a data segment.
        for (sections, address) in [(6, ro_addr), (7, code_addr)] {
            let mut segments = vec![
                lith_abi::HotSegment { address: code_addr, size: page, protection: 5, content: CODE },
                lith_abi::HotSegment { address: ro_addr, size: page, protection: 1, content: &ro_bytes },
            ];
            segments.extend((0..sections).map(|i| lith_abi::HotSegment {
                address, size: 4, protection: lith_abi::SEG_DWARF + i, content: &[],
            }));
            assert!(arena.commit(segments, code_addr).is_err(), "{sections} debug sections at {address:#x}");
        }
        assert_eq!(arena.remaining(), 4 * page);

        // SAFETY: both calls finish before the evaluation arena is dropped.
        let batch = unsafe { owner.commit(vec![
            lith_abi::HotSegment { address: code_addr, size: page, protection: 5, content: CODE },
            lith_abi::HotSegment { address: ro_addr, size: page, protection: 1, content: &ro_bytes },
            lith_abi::HotSegment { address: eh_addr, size: eh_size, protection: lith_abi::SEG_EH_FRAME, content: &[] },
        ], code_addr) }.unwrap();
        assert!(!owner.registrations.is_empty());

        extern "C-unwind" fn noop() {}
        extern "C-unwind" fn boom() { panic!("unwound-through-jit-frame"); }

        // SAFETY: CODE implements `extern "C-unwind" fn(extern "C-unwind" fn()) -> u32`
        // and its FDE has been registered with the platform unwinder.
        let trampoline: extern "C-unwind" fn(extern "C-unwind" fn()) -> u32 =
            unsafe { std::mem::transmute(batch.entry()) };
        assert_eq!(trampoline(noop), 42);
        let caught = std::panic::catch_unwind(|| trampoline(boom));
        let payload = caught.expect_err("panic must unwind cleanly across JIT frame");
        assert_eq!(payload.downcast_ref::<&str>().copied(), Some("unwound-through-jit-frame"));
    }
}
