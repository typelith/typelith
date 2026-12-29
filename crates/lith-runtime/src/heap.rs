//! One concrete Heap, not a Heap trait. Both Scope modes
//! share object operations; detached heaps count references but never collect.
use crate::{
    allocator::Allocator,
    gc::{
        count::{self, Birth},
        GcState,
    },
    isolate::units::ProgramHandle,
};
use core::ptr;
use lith_abi::{BytesObject, ObjectHeader, ProgramInfo, Slot, TypeId, Value, TYPE_ID_MASK};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Isolate,
    Detached,
}

pub struct Heap {
    #[cfg(test)]
    pub(crate) fail_allocations: bool,
    pub allocator: Allocator,
    pub gc: GcState,
    /// Per-isolate `ObjectKind::Globals` slot table (null / 0 for detached or standalone heaps).
    pub(crate) globals: *mut Slot,
    pub(crate) globals_len: u32,
    mode: Mode,
    /// `gc.types.info()`, cached for hot metadata reads. Written only with the image.
    pub(crate) program: *const ProgramInfo,
    /// Type tables are immutable within an image epoch. Never share IDs between heaps.
    pub(crate) native_names: Option<std::collections::HashMap<Vec<u8>, TypeId>>,
    /// G installs its policy here. Called only at a safe allocation point.
    pub before_allocate: Option<unsafe fn(&mut Heap)>,
    /// Job boundary only: all uncounted program frames have returned. Unlike
    /// before_allocate, this hook must not conservatively retain stale stacks.
    pub at_idle: Option<unsafe fn(&mut Heap)>,
    /// Sticky shadow-probe flag, local even when heaps share program metadata.
    pub(crate) shadows_any: bool,
    /// Candidate extension entry by key. Never retains a key, object or value.
    pub(crate) ext_hints: [core::cell::Cell<u32>; 1024],
    /// Next candidate row for sequential own-property probes. No pointers or presence bits.
    pub(crate) own_row: core::cell::Cell<usize>,
    /// Recent decimal property keys. Each occupied entry owns one counted string.
    pub(crate) decimal_keys: Vec<(u32, Value)>,
    pub(crate) regex_matches: crate::text::regex::AsciiMatches,
    /// Two most recent RegExp transcodes, each owning a counted reference
    /// to prevent address reuse until eviction or whole-heap teardown.
    pub(crate) regex_wide: [Option<(Value, Box<crate::text::regex::WideText>)>; 2],
    /// Byte storage an in-flight lith:ffi call is using, with its pin count: neither detach nor transfer
    /// may take it away until the call returned (object/bytes.rs `lithrt_bytes_pin`). A few entries at most.
    pub(crate) pinned_bytes: Vec<(*mut BytesObject, u32)>,
}
impl Heap {
    pub fn detached() -> Self {
        Self::with_image(Mode::Detached, ProgramHandle::EMPTY)
    }
    #[cfg(test)]
    pub(crate) fn new(mode: Mode, program: *const ProgramInfo) -> Self {
        Self::with_image(mode, unsafe { ProgramHandle::root(program) })
    }
    pub(crate) fn with_image(mode: Mode, image: ProgramHandle) -> Self {
        Self {
            #[cfg(test)]
            fail_allocations: false,
            allocator: Allocator::new(),
            program: image.info(),
            gc: GcState::new(image),
            globals: ptr::null_mut(),
            globals_len: 0,
            mode,
            native_names: None,
            before_allocate: None,
            at_idle: None,
            shadows_any: false,
            ext_hints: [const { core::cell::Cell::new(0) }; 1024],
            own_row: core::cell::Cell::new(0),
            decimal_keys: Vec::new(),
            regex_matches: Default::default(),
            regex_wide: [None, None],
            pinned_bytes: Vec::new(),
        }
    }
    pub fn mode(&self) -> Mode {
        self.mode
    }
    pub fn collects(&self) -> bool {
        self.mode == Mode::Isolate
    }
    pub fn program(&self) -> *const ProgramInfo {
        self.program
    }
    /// # Safety
    /// Live stack references must be visible to G's allocation-point collector.
    /// Initialize the returned object's fields before the next collection point.
    #[inline(always)]
    pub unsafe fn allocate(
        &mut self,
        type_id: TypeId,
        bytes: usize,
        birth: Birth,
    ) -> *mut ObjectHeader {
        self.allocate_for_copy(type_id, bytes, birth, 0..0)
    }

    /// As for allocate, but the caller initializes the given non-reference
    /// payload immediately. No safepoint may precede the copy.
    #[inline(always)]
    pub(crate) unsafe fn allocate_for_copy(
        &mut self, type_id: TypeId, bytes: usize, birth: Birth, overwrite: core::ops::Range<usize>,
    ) -> *mut ObjectHeader {
        debug_assert!(crate::object::value::BOXED_I32 || type_id != lith_abi::TYPE_BOXED_I32, "a boxed i32 on a 64-bit target");
        #[cfg(test)]
        if self.fail_allocations {
            return ptr::null_mut();
        }
        if type_id.0 == 0 || type_id.0 > TYPE_ID_MASK {
            return ptr::null_mut();
        }
        if self.collects() && (self.gc.allocation_due() ||
            self.allocator.allocated_bytes.wrapping_sub(self.gc.policy.zct_watermark) >= 8 << 20) {
            if let Some(collect) = self.before_allocate {
                collect(self);
            }
        }
        let (object, size) = self.allocator.allocate_for_copy(bytes, overwrite);
        if object.is_null() {
            return object;
        }
        if crate::gc::pressure::cycle_charge_kind(type_id) {
            self.gc.resize_charge(0, size);
        }
        count::init_birth(self, object, type_id, birth);
        object
    }
}
