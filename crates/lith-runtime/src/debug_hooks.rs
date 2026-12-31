//! Where a debugger hangs into the runtime. Everything here is ordinary code: the debugger (`inspector`, `inspect_heap`) is named by
//! `lith_debug_runtime` alone, which only the generated `main` of a program built for inspection calls. So the linker leaves it out of every
//! other program, and nothing there can switch it on: no variable of the environment is read before `attach`.
//!
//! Without a debugger there is no table. Births and deaths of objects are too many to ask for one: `Allocator::sample` leads the births over
//! the slow way of the allocator, and an object that has a number says so in `HF_NUMBERED`.
use crate::{gc::roots::RootSnapshot, heap::Heap, isolate::Reference, object::shared::SharedBlockId};
use lith_abi::{ObjectHeader, Value};
use std::{io, sync::{Arc, OnceLock}};

pub(crate) struct Hooks {
    /// The session of an isolate that is about to run, if somebody waits for one.
    pub attach: fn(u32, Arc<Reference>, &mut Heap) -> io::Result<Option<Box<dyn Attached>>>,
    /// The event loop is between two jobs.
    pub idle: fn(&mut Heap),
    /// The event loop is about to wait.
    pub parked: fn(),
    /// Nothing caught the value.
    pub uncaught: unsafe fn(&Heap, Value),
    /// The process ends without an end of its sessions.
    pub flush: fn(),
    /// What only the debugger holds lives on.
    pub roots: unsafe fn(&mut Heap, &mut RootSnapshot),
    /// A block is about to be born in a heap that is sampled. Nothing of it is there but the header.
    pub allocated: unsafe fn(*mut ObjectHeader, usize),
    /// An object with `HF_NUMBERED` dies.
    pub retired: unsafe fn(*mut ObjectHeader),
    pub block_retired: fn(SharedBlockId),
}
pub(crate) trait Attached {
    fn finish(self: Box<Self>, code: i32);
}

static HOOKS: OnceLock<&'static Hooks> = OnceLock::new();

#[inline]
pub(crate) fn hooks() -> Option<&'static Hooks> {
    HOOKS.get().copied()
}

/// Before the program runs. Only the generated `main` of a program built for inspection names it (the row `debugger` of the manifest).
#[no_mangle]
pub extern "C" fn lith_debug_runtime() {
    HOOKS.get_or_init(|| &crate::inspector::HOOKS);
}
lith_macros::manifest!(r#"{"k":"debugger","symbol":"lith_debug_runtime"}"#);

/// See `Hooks::allocated`.
#[cold]
#[inline(never)]
pub(crate) unsafe fn allocated(object: *mut ObjectHeader, bytes: usize) {
    if let Some(hooks) = hooks() { (hooks.allocated)(object, bytes); }
}
/// See `Hooks::retired`.
#[cold]
#[inline(never)]
pub(crate) unsafe fn retired(object: *mut ObjectHeader) {
    if let Some(hooks) = hooks() { (hooks.retired)(object); }
}
pub(crate) fn flush() {
    if let Some(hooks) = hooks() { (hooks.flush)(); }
}
