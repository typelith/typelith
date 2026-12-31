//! The native stack as raw return addresses (`symbolize` turns them into `at <function> (<file>:<line>:<column>)`).
//!
//! An error records it when it is made: std's Error keeps the addresses in a field of its own (`lithrt_error_frames`) until
//! somebody asks for the text (`lithrt_error_frames_text`). They are a bytes object without references, so the collector has
//! nothing to do. For any other value that is thrown the isolate records the stack of the throw while the exception is in
//! flight, for the report of an uncaught one: exceptions travel as sentinel returns, and every frame is gone by then.
//!
//! Compiled functions keep frame pointers when line tables are on (m5-debug.ts, `"frame-pointer"="all"`), and so does this
//! crate in the liblith.a build (`-C force-frame-pointers`, crates/lith-prebuild/liblith.toml), so the chain of saved
//! frame pointers is the whole stack. The walk stays inside the thread's stack and never follows a link that does not
//! climb; a broken chain just ends the trace early.
use crate::platform::stack::Bounds;
use crate::{object::{bytes, string}, symbolize};
use lith_abi::{BytesObject, ClosureObject, LithrtErrorFramesAwaitingFn, LithrtErrorFramesFn, LithrtErrorFramesTextFn, LithrtValueAtFn, ObjectHeader, Value, TYPE_BYTES, VAL_UNDEFINED};
use super::{Birth, Isolate};

/// A trace shows ten frames; the others are for the constructors of the error, which it leaves out.
pub const MAX_FRAMES: usize = 16;
/// The suspended callers come behind the frames of the stack, at most as many as a trace shows.
const MAX_ENTRIES: usize = MAX_FRAMES + symbolize::SHOWN;

/// The stack of the caller as a value that only `lithrt_error_frames_text` reads; undefined where it is not known.
///
/// # Safety
/// `iso` is the isolate of the calling thread.
#[no_mangle]
pub unsafe extern "C" fn lithrt_error_frames(iso: *mut lith_abi::Isolate) -> Value {
    let iso = &mut *iso.cast::<Isolate>();
    let mut trace = ThrowTrace::EMPTY;
    trace.walk(frame_pointer(), iso.stack_bounds);
    let pcs = trace.frames();
    if pcs.is_empty() { VAL_UNDEFINED } else { trace.to_bytes(iso) }
}
const _: LithrtErrorFramesFn = lithrt_error_frames;

/// `frames` with a suspended caller behind them: the coroutine whose frame closure is `step`, or for anything else
/// element `element` of a `Promise.all`.
///
/// # Safety
/// As `lithrt_error_frames_text`; a closure given as `step` is that of a coroutine, whose state is in slot 0.
#[no_mangle]
pub unsafe extern "C" fn lithrt_error_frames_awaiting(iso: *mut lith_abi::Isolate, frames: Value, step: Value, element: f64) -> Value {
    let iso = &mut *iso.cast::<Isolate>();
    let mut trace = ThrowTrace::EMPTY;
    trace.read(frames);
    let entry = if step.is_heap_ref() {
        let closure = step.as_ptr::<ClosureObject<[Value; 1]>>();
        symbolize::awaiting((*closure).code as usize, (*closure).slots[0].as_number() as usize)
    } else {
        Some(symbolize::element(element as usize))
    };
    let added = entry.filter(|_| trace.len < MAX_ENTRIES).map(|entry| {
        trace.pcs[trace.len] = entry;
        trace.len += 1;
        trace.to_bytes(iso)
    });
    match added {
        Some(value) if value.is_heap_ref() => value,
        _ => {
            crate::gc::count::retain(frames);
            frames
        }
    }
}
const _: LithrtErrorFramesAwaitingFn = lithrt_error_frames_awaiting;

/// The object whose address `ref.address` gave (the bits of the number are the address), as a reference of its own.
///
/// # Safety
/// The object at `address` is alive.
#[no_mangle]
pub unsafe extern "C" fn lithrt_value_at(address: f64) -> Value {
    let value = Value::from_addr(address.to_bits() as usize);
    crate::gc::count::retain(value);
    value
}
const _: LithrtValueAtFn = lithrt_value_at;

/// The lines `\n    at …` for what `lithrt_error_frames` gave (empty without line tables), undefined for any other value.
///
/// # Safety
/// As `lithrt_error_frames`; a bytes object reaches this function only from there.
#[no_mangle]
pub unsafe extern "C" fn lithrt_error_frames_text(iso: *mut lith_abi::Isolate, frames: Value) -> Value {
    let iso = &mut *iso.cast::<Isolate>();
    let mut trace = ThrowTrace::EMPTY;
    if !trace.read(frames) {
        return VAL_UNDEFINED;
    }
    let lines = symbolize::of_error(trace.frames());
    let text = if lines.is_empty() { lines } else { std::format!("\n{}", lines.trim_end()) };
    let p = string::from_utf8(&mut iso.heap, text.as_bytes(), Birth::Normal);
    if p.is_null() { VAL_UNDEFINED } else { Value::from_ptr(p) }
}
const _: LithrtErrorFramesTextFn = lithrt_error_frames_text;

#[derive(Clone, Copy)]
pub struct ThrowTrace {
    len: usize,
    pcs: [usize; MAX_ENTRIES],
}

impl ThrowTrace {
    pub const EMPTY: ThrowTrace = ThrowTrace { len: 0, pcs: [0; MAX_ENTRIES] };

    /// Return addresses, innermost first.
    pub fn frames(&self) -> &[usize] {
        &self.pcs[..self.len]
    }

    /// What `to_bytes` made; false for any other value.
    ///
    /// # Safety
    /// A bytes object reaches this function only from `to_bytes`.
    unsafe fn read(&mut self, frames: Value) -> bool {
        if !frames.is_heap_ref() || (*frames.as_ptr::<ObjectHeader>()).type_id() != TYPE_BYTES {
            return false;
        }
        let object = frames.as_ptr::<BytesObject>();
        self.len = ((*object).length / size_of::<usize>()).min(MAX_ENTRIES);
        core::ptr::copy_nonoverlapping((*object).data, self.pcs.as_mut_ptr().cast(), self.len * size_of::<usize>());
        true
    }

    unsafe fn to_bytes(&self, iso: &mut Isolate) -> Value {
        let pcs = self.frames();
        let p = bytes::new(&mut iso.heap, size_of_val(pcs), Birth::Normal);
        if p.is_null() {
            return VAL_UNDEFINED;
        }
        core::ptr::copy_nonoverlapping(pcs.as_ptr().cast(), (*p).data, size_of_val(pcs));
        Value::from_ptr(p)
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
