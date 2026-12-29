//! The native stack at the latest throw, kept as raw return addresses for exception reports
//! (`symbolize` turns them into `at <function> (<file>:<line>:<column>)`).
//!
//! Exceptions travel as sentinel returns : by the time the scheduler reports one, every frame has
//! returned, so the stack is recorded where the exception is raised (`Isolate::set_exception`). Compiled functions keep
//! frame pointers when line tables are on (m5-debug.ts, `"frame-pointer"="all"`), and so does this crate in the
//! liblith.a build (`-C force-frame-pointers`, crates/lith-prebuild/liblith.toml), so the chain of saved
//! frame pointers is the whole stack. The walk stays inside the thread's stack and never follows a link that does not
//! climb; a broken chain just ends the trace early.
use crate::platform::stack::Bounds;
use crate::{gc::weak, object::string, symbolize};
use lith_abi::{LithrtExceptionTraceFn, LithrtIsolateCatchFn, ObjectPtr, StringHeader, Value, VAL_HOLE};
use super::{Birth, Isolate};

pub const MAX_FRAMES: usize = 32;

/// Dev landing pads have already read the value and ruled out cooperative exit.
/// The first stack survives rethrows of the same object, including rejected awaits.
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_catch(iso: *mut lith_abi::Isolate) {
    let iso = &mut *iso.cast::<Isolate>();
    let value = iso.exception();
    weak::remember_throw(&mut iso.heap, value, iso.throw_trace.frames());
    iso.set_exception(VAL_HOLE);
}
const _: LithrtIsolateCatchFn = lithrt_isolate_catch;

impl Isolate {
    pub(super) fn format_trace(&self, value: Value) -> String {
        let pcs = weak::throw_pcs(&self.heap, value).unwrap_or_else(|| {
            if value == self.exception() { self.throw_trace.frames() } else { &[] }
        });
        if pcs.is_empty() { return String::new(); }
        symbolize::format(&symbolize::symbolize(pcs))
    }
}

/// Symbolize only when a caught exception is actually reported.
#[no_mangle]
pub unsafe extern "C" fn lithrt_exception_trace(iso: *mut lith_abi::Isolate, value: Value) -> ObjectPtr<StringHeader> {
    let iso = &mut *iso.cast::<Isolate>();
    let text = iso.format_trace(value);
    ObjectPtr::from_header(string::from_utf8(&mut iso.heap, text.as_bytes(), Birth::Normal).cast())
}
const _: LithrtExceptionTraceFn = lithrt_exception_trace;

#[derive(Clone, Copy)]
pub struct ThrowTrace {
    len: usize,
    pcs: [usize; MAX_FRAMES],
}

impl ThrowTrace {
    pub const EMPTY: ThrowTrace = ThrowTrace { len: 0, pcs: [0; MAX_FRAMES] };

    /// Return addresses, innermost first.
    pub fn frames(&self) -> &[usize] {
        &self.pcs[..self.len]
    }

    /// Record the frames above `fp` (a frame pointer: `[fp]` is the caller's, `[fp + 8]` the return address).
    ///
    /// # Safety
    /// `bounds` must be the readable stack of the calling thread; every address the chain reaches inside it is read.
    pub unsafe fn walk(&mut self, mut fp: usize, bounds: Bounds) {
        self.len = 0;
        while self.len < MAX_FRAMES {
            if !fp.is_multiple_of(core::mem::align_of::<usize>()) || fp < bounds.lower || fp.saturating_add(2 * core::mem::size_of::<usize>()) > bounds.upper {
                return;
            }
            let saved = *(fp as *const usize);
            let ret = *((fp + core::mem::size_of::<usize>()) as *const usize);
            if ret == 0 {
                return;
            }
            self.pcs[self.len] = ret;
            self.len += 1;
            if saved <= fp {
                return;
            }
            fp = saved;
        }
    }

    /// Record the stack of the caller of this function.
    ///
    /// Not inlined: the frame pointer read below must be this function's own, so the first address recorded is where it
    /// returns to (a compiled function, or the runtime function it was inlined into).
    ///
    /// # Safety
    /// As `walk`.
    #[inline(never)]
    pub unsafe fn capture(&mut self, bounds: Bounds) {
        self.walk(frame_pointer(), bounds);
    }
}

#[cfg(target_arch = "x86_64")]
#[inline(always)]
fn frame_pointer() -> usize {
    let fp: usize;
    unsafe { core::arch::asm!("mov {}, rbp", out(reg) fp, options(nomem, nostack, preserves_flags)) };
    fp
}

#[cfg(target_arch = "aarch64")]
#[inline(always)]
fn frame_pointer() -> usize {
    let fp: usize;
    unsafe { core::arch::asm!("mov {}, x29", out(reg) fp, options(nomem, nostack, preserves_flags)) };
    fp
}

#[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
#[inline(always)]
fn frame_pointer() -> usize {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake stack: frame i at word 4 * i holds [saved fp, return address].
    fn chain(stack: &mut [usize; 64], frames: usize) -> Bounds {
        let base = stack.as_ptr() as usize;
        for i in 0..frames {
            let at = 4 * i;
            stack[at] = if i + 1 < frames { base + 8 * 4 * (i + 1) } else { 0 };
            stack[at + 1] = 0x1000 + i;
        }
        Bounds { lower: base, upper: base + 64 * 8 }
    }

    #[test]
    fn walks_the_saved_frame_pointer_chain() {
        let mut stack = [0usize; 64];
        let bounds = chain(&mut stack, 5);
        let mut t = ThrowTrace::EMPTY;
        unsafe { t.walk(stack.as_ptr() as usize, bounds) };
        assert_eq!(t.frames(), [0x1000, 0x1001, 0x1002, 0x1003, 0x1004]);
    }

    #[test]
    fn stops_at_a_link_that_leaves_the_stack_or_does_not_climb() {
        let mut stack = [0usize; 64];
        let bounds = chain(&mut stack, 5);
        let base = stack.as_ptr() as usize;
        stack[8] = 0xdead_0000; // frame 2's caller is outside the stack
        let mut t = ThrowTrace::EMPTY;
        unsafe { t.walk(stack.as_ptr() as usize, bounds) };
        assert_eq!(t.frames(), [0x1000, 0x1001, 0x1002]);
        stack[8] = base + 8 * 4; // a cycle back to frame 1
        unsafe { t.walk(stack.as_ptr() as usize, bounds) };
        assert_eq!(t.frames(), [0x1000, 0x1001, 0x1002]);
        unsafe { t.walk(stack.as_ptr() as usize + 3, bounds) }; // misaligned start
        assert!(t.frames().is_empty());
    }

    #[test]
    fn at_most_max_frames_are_kept() {
        let mut stack = [0usize; 4 * (MAX_FRAMES + 8)];
        let base = stack.as_ptr() as usize;
        for i in 0..MAX_FRAMES + 8 {
            stack[4 * i] = base + 32 * (i + 1);
            stack[4 * i + 1] = 0x2000;
        }
        let bounds = Bounds { lower: base, upper: base + stack.len() * 8 };
        let mut t = ThrowTrace::EMPTY;
        unsafe { t.walk(base, bounds) };
        assert_eq!(t.frames().len(), MAX_FRAMES);
    }
}
