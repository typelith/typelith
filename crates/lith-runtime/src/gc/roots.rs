//! One conservative root snapshot per collection. Pins and runtime tables own
//! counts: trial deletion leaves those external counts as roots. Static objects
//! are never written; writable immortal globals are enumerated by Full.
use super::{debug, trace::ArrayStorage, GcState};
use crate::{allocator::Allocator, heap::Heap, platform::stack};
use lith_abi::*;
use std::vec::Vec;

/// Conservative resolution over the allocator's incrementally maintained
/// address map: O(1) per word, nothing rebuilt per collection. Holds the
/// allocator borrow, so no allocation or free can happen while one is alive.
pub struct Index<'a> {
    pub allocator: &'a Allocator,
}
impl<'a> Index<'a> {
    pub fn new(allocator: &'a Allocator) -> Self {
        Self { allocator }
    }
    /// Resolve interiors, including ArrayStorage -> owner. Never dereference an
    /// arbitrary word before establishing ownership in the address map; a page
    /// may still resolve a word to a free slot, rejected here by TYPE_NONE.
    #[inline(always)]
    pub unsafe fn resolve(&self, word: usize) -> Option<*mut ObjectHeader> {
        let object = self.allocator.block_of(word)?;
        match (*object).type_id() {
            TYPE_NONE => None,
            TYPE_ARRAY_STORAGE => Some((*object.cast::<ArrayStorage>()).owner),
            _ => Some(object),
        }
    }
}
#[derive(Default)]
pub struct RootSnapshot {
    // Negative filter only. A hit always checks the exact address.
    slots: [u64; 32],
    set: std::collections::HashSet<usize, core::hash::BuildHasherDefault<super::weak::AddressHasher>>,
    pub objects: Vec<*mut ObjectHeader>,
    pub words: usize,
}
impl RootSnapshot {
    pub unsafe fn mark(&mut self, object: *mut ObjectHeader) {
        if object.is_null() || (*object).type_and_flags & HF_STATIC != 0 || !self.set.insert(object as usize)
        {
            return;
        }
        self.slots[Self::bucket(object)] |= Self::bit(object);
        self.objects.push(object);
    }
    pub unsafe fn word(&mut self, gc: &mut GcState, index: &Index, word: usize, slot: usize) {
        if word < HEAP_REF_MIN as usize || word as u64 >= DOUBLE_OFFSET {
            return;
        }
        let a = index.resolve(word);
        let b = index.resolve(word - 1); // one-past the preceding block
        let c = index.resolve(word.wrapping_add(HEAP_REF_MIN as usize)); // lowered isRef
        for p in [a, b, c].into_iter().flatten() {
            self.mark(p);
        }
        if gc.flags != 0 {
            debug::on_scan(gc, index, word, slot, a.is_some() || b.is_some() || c.is_some());
        }
    }
    /// # Safety
    /// Words describe roots belonging to this heap (or arbitrary non-pointers).
    pub unsafe fn from_words(heap: &mut Heap, words: &[usize]) -> Self {
        let index = Index::new(&heap.allocator);
        let mut roots = Self::default();
        for word in words {
            roots.word(&mut heap.gc, &index, *word, word as *const usize as usize);
        }
        roots.words = words.len();
        roots
    }
    #[inline(always)]
    fn bucket(p: *mut ObjectHeader) -> usize {
        (p as usize >> 10) & 31
    }
    fn bit(p: *mut ObjectHeader) -> u64 {
        1u64.rotate_left((p as usize >> 4) as u32)
    }
    #[inline(always)]
    pub fn contains(&self, p: *mut ObjectHeader) -> bool {
        self.slots[Self::bucket(p)] & Self::bit(p) != 0 && self.lookup(p)
    }
    // A filter miss is the common case on a cascade. Keep the exact hash
    // probe out of each monomorphized slot visitor.
    #[inline(never)]
    fn lookup(&self, p: *mut ObjectHeader) -> bool {
        self.set.contains(&(p as usize))
    }
    pub fn clear(&mut self) {
        self.slots.fill(0);
        self.set.clear();
        self.objects.clear();
    }
}
/// Saves the callee-saved registers into the caller's (`scan`) stack frame (the effect of `llvm.eh.unwind.init`): managed references the callers keep in those registers
/// land in the scanned stack range. Uses stable inline assembly (`link_llvm_intrinsics` is a nightly feature); rustc compiles it,
/// not the in-process LLVM pipeline, which has no assembly parser (`scan` is not an inlinable function). If the register assigned to the assembly is itself callee-saved, `scan`'s prologue has already
/// saved its original value into this frame, which is scanned too.
#[inline(always)]
fn spill_callee_saved(slots: &mut [usize; CALLEE_SAVED]) {
    let p = slots.as_mut_ptr();
    #[cfg(target_arch = "aarch64")]
    unsafe {
        core::arch::asm!(
            "stp x19, x20, [{0}]",
            "stp x21, x22, [{0}, #16]",
            "stp x23, x24, [{0}, #32]",
            "stp x25, x26, [{0}, #48]",
            "stp x27, x28, [{0}, #64]",
            "str x29, [{0}, #80]",
            "stp d8, d9, [{0}, #88]",
            "stp d10, d11, [{0}, #104]",
            "stp d12, d13, [{0}, #120]",
            "stp d14, d15, [{0}, #136]",
            in(reg) p,
            options(nostack, preserves_flags),
        );
    }
    #[cfg(all(target_arch = "x86_64", not(windows)))]
    unsafe {
        core::arch::asm!(
            "mov [{0}], rbx",
            "mov [{0} + 8], rbp",
            "mov [{0} + 16], r12",
            "mov [{0} + 24], r13",
            "mov [{0} + 32], r14",
            "mov [{0} + 40], r15",
            in(reg) p,
            options(nostack, preserves_flags),
        );
    }
    #[cfg(all(target_arch = "x86_64", windows))]
    unsafe {
        core::arch::asm!(
            "mov [{0}], rbx",
            "mov [{0} + 8], rbp",
            "mov [{0} + 16], r12",
            "mov [{0} + 24], r13",
            "mov [{0} + 32], r14",
            "mov [{0} + 40], r15",
            "mov [{0} + 48], rdi",
            "mov [{0} + 56], rsi",
            "movups [{0} + 64], xmm6",
            "movups [{0} + 80], xmm7",
            "movups [{0} + 96], xmm8",
            "movups [{0} + 112], xmm9",
            "movups [{0} + 128], xmm10",
            "movups [{0} + 144], xmm11",
            "movups [{0} + 160], xmm12",
            "movups [{0} + 176], xmm13",
            "movups [{0} + 192], xmm14",
            "movups [{0} + 208], xmm15",
            in(reg) p,
            options(nostack, preserves_flags),
        );
    }
}
#[cfg(target_arch = "aarch64")]
const CALLEE_SAVED: usize = 19;
#[cfg(all(target_arch = "x86_64", not(windows)))]
const CALLEE_SAVED: usize = 8;
// Windows: eight registers, and xmm6 to xmm15 at two words each.
#[cfg(all(target_arch = "x86_64", windows))]
const CALLEE_SAVED: usize = 8 + 10 * 2;
/// # Safety
/// Called on the heap's owner thread, with no uninitialized managed objects.
/// `top` must be within bounds; 0 selects the OS stack upper bound for library
/// calls. The caller keeps all managed references live across this call.
#[inline(never)]
pub unsafe fn scan(heap: &mut Heap, bounds: stack::Bounds, top: usize) -> RootSnapshot {
    let mut saved = [0usize; CALLEE_SAVED];
    spill_callee_saved(&mut saved);
    let index = Index::new(&heap.allocator);
    let roots = scan_range(&mut heap.gc, &index, bounds, top);
    core::hint::black_box(roots.words); // keep this frame through the scan
    core::hint::black_box(&saved);
    roots
}
#[inline(never)]
unsafe fn scan_range(gc: &mut GcState, index: &Index, bounds: stack::Bounds, top: usize) -> RootSnapshot {
    let marker = 0usize;
    let low = core::ptr::addr_of!(marker) as usize & !7;
    let high = if top == 0 {
        bounds.upper
    } else {
        top.min(bounds.upper)
    };
    assert!(
        bounds.contains(low) && low <= high,
        "GC on foreign stack / invalid stack top"
    );
    scan_words(gc, index, low, high)
}
/// The loop runs in its own frame, entirely below `low`: resolution
/// temporaries (`word - 1`, page and range addresses) spilled by the scanner
/// must never be read back as stack words. Above `low` scan_range holds only
/// stack bounds and its callers' (spilled callee-saved) frames.
#[inline(never)]
unsafe fn scan_words(gc: &mut GcState, index: &Index, low: usize, high: usize) -> RootSnapshot {
    let mut roots = RootSnapshot::default();
    let mut address = low;
    while address + 8 <= high {
        roots.word(gc, index, (address as *const usize).read_volatile(), address);
        address += 8;
    }
    roots.words = (high - low) / 8;
    roots
}

// Public spelling used by embedding tests.
pub type Roots = RootSnapshot;

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod windows_tests {
    use super::*;
    #[test]
    fn a_word_only_in_xmm6_is_among_the_spilled_registers() {
        let mut saved = [0usize; CALLEE_SAVED];
        // SAFETY: writes a register the block declares as clobbered.
        unsafe { core::arch::asm!("movq xmm6, {v}", v = in(reg) 0x5A5A_1234usize, out("xmm6") _) };
        spill_callee_saved(&mut saved);
        assert!(saved.contains(&0x5A5A_1234));
    }
}
