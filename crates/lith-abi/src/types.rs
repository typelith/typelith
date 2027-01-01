use core::ffi::c_void;

/// Called with the id of the isolate that ends.
pub type TeardownHook = unsafe extern "C" fn(isolate: u64);

/// Runtime status. Unknown future codes remain representable across FFI.
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status(pub u32);
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TypeId(pub u32);

impl ObjectHeader {
    #[inline]
    pub const fn type_id(&self) -> TypeId {
        TypeId(self.type_and_flags & TYPE_ID_MASK)
    }
    #[inline]
    pub const fn flags(&self) -> u32 {
        self.type_and_flags & !TYPE_ID_MASK
    }
}

/// Low tags distinguish inline numbers from aligned pointers and specials.
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Val32(pub u32);

impl Val32 {
    pub const fn is_heap_ref(self) -> bool {
        self.0 & VAL32_TAG_MASK == 0 && self.0 >= HEAP_REF_MIN as u32
    }

    pub const fn is_number(self) -> bool {
        self.0 & VAL32_TAG_MASK != 0
    }

    /// Preserve the whole integer or request a box. Never silently wrap i30.
    pub const fn smi(n: i32) -> Option<Self> {
        if n < -(1 << 29) || n >= 1 << 29 {
            None
        } else {
            Some(Self((n as u32) << VAL32_SMI_SHIFT | VAL32_SMI_TAG))
        }
    }

    pub const fn as_smi(self) -> Option<i32> {
        if self.0 & VAL32_TAG_MASK == VAL32_SMI_TAG { Some((self.0 as i32) >> VAL32_SMI_SHIFT) } else { None }
    }

    pub const fn number(n: f32) -> Self {
        // Clearing the sole mantissa bit of a signaling NaN would yield infinity.
        Self(if n.is_nan() { F32_CANONICAL_NAN } else { n.to_bits() } | VAL32_FLOAT_TAG)
    }

    /// Caller has checked is_number(). Use as_smi for exact integers.
    pub const fn as_number(self) -> f32 {
        if self.0 & VAL32_FLOAT_TAG != 0 {
            f32::from_bits(self.0 & !VAL32_FLOAT_TAG)
        } else {
            ((self.0 as i32) >> VAL32_SMI_SHIFT) as f32
        }
    }
}

#[cfg(target_pointer_width = "32")]
pub use self::Val32 as Value;

/// Specials < 4096, heap addresses < 2^49, offset IEEE-754 numbers.
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg(target_pointer_width = "64")]
pub struct Value(pub u64);
#[cfg(target_pointer_width = "64")]
impl Value {
    #[inline]
    pub const fn is_heap_ref(self) -> bool {
        self.0 >= HEAP_REF_MIN && self.0 < DOUBLE_OFFSET
    }
    #[inline]
    pub const fn is_number(self) -> bool {
        self.0 >= DOUBLE_OFFSET
    }
    #[inline]
    pub fn number(n: f64) -> Self {
        Self(
            (if n.is_nan() {
                CANONICAL_NAN
            } else {
                n.to_bits()
            })
            .wrapping_add(DOUBLE_OFFSET),
        )
    }
    /// Caller has checked is_number().
    #[inline]
    pub fn as_number(self) -> f64 {
        f64::from_bits(self.0.wrapping_sub(DOUBLE_OFFSET))
    }
}
macro_rules! value_conversions {
    ($value:ident) => {
        impl $value {
            #[inline(always)]
            pub const fn from_addr(addr: usize) -> Self { Self(addr as _) }
            #[inline(always)]
            pub const fn addr(self) -> usize { self.0 as usize }
            #[inline(always)]
            pub fn from_ptr<T>(p: *const T) -> Self { Self::from_addr(p as usize) }
            #[inline(always)]
            pub fn as_ptr<T>(self) -> *mut T { self.addr() as *mut T }
            #[inline(always)]
            pub fn from_f64(n: f64) -> Self { Self::number(n as _) }
            #[inline(always)]
            pub fn as_f64(self) -> f64 { self.as_number() as f64 }
        }
    };
}
value_conversions!(Val32);
#[cfg(target_pointer_width = "64")]
value_conversions!(Value);

/// Mailbox-safe primitive. Construction excludes heap refs and internal sentinels.
#[repr(transparent)]
#[derive(Clone, Copy)]
pub struct Immediate(Value);
impl Immediate {
    #[inline]
    pub const fn new(value: Value) -> Option<Self> {
        if value.is_number() || value.0 <= VAL_TRUE.0 {
            Some(Self(value))
        } else {
            None
        }
    }
    #[inline]
    pub const fn value(self) -> Value {
        self.0
    }
}

/// Interpreted only through TypeInfo.slot_kinds. One target word.
#[repr(C)]
#[derive(Clone, Copy)]
pub union Slot {
    pub value: Value,
    pub number: JsFloat,
    pub boolean: i32,
    pub int32: i32,
    #[cfg(target_pointer_width = "32")]
    pub bits: u32,
    #[cfg(target_pointer_width = "64")]
    pub bits: u64,
}
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SlotKind(pub u8);

/// Callable object. Every caller (compiled code, `lithrt_call`) jumps straight to `code`: a compiled closure stores its
/// `@lith_cthunk.*` adapter (a link-time relocation), a Rust function (`TYPE_NATIVE_FUNCTION`) stores
/// `lithrt_native_closure_entry` with its `NativeObject` in `slots[0]`. Metadata of an `ObjectKind::Closure` row describes
/// the words after the header as for `SlotObject`: slot 0 is `code` (declare it `SlotKind::None`; the collector never reads
/// it as a Value), slot 1 is the own-property extension Value, and slot `i >= 2` is `slots[i - 2]`.
/// `lithrt_call` (receiver `VAL_UNDEFINED`) calls a Rust function's vtable directly and returns its status unchanged;
/// compiled code jumps to `code`, where a bare failure status becomes a pending exception. Known gap: that exception is
/// a message string, not an `Error` object.
/// Returns the result, or `VAL_EXCEPTION` with the isolate's pending exception set. Missing arguments are the callee's
/// to default; extra ones are ignored. Arguments, `this_val` and the result carry no counts (borrowed, as for every Value
/// in a call). `this_val` is the call's receiver : `VAL_UNDEFINED` for a plain call `f(x)`, the boxed receiver
/// for a member call `o.f(x)` or `f.call(recv, x)`. A target without a `this` parameter (and every Rust function behind
/// `lithrt_native_closure_entry`) ignores it; a class method's static closure checks it against its class.
pub type ClosureEntryFn = unsafe extern "C" fn(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>, this_val: Value, args: *const Value, argc: u32) -> Value;

/// Rust-only borrowed views, never passed by value across the C boundary.
#[repr(C, u32)]
pub enum StringVariant<'a> {
    Ascii(&'a AsciiString) = 0,
    Utf16(&'a Utf16String) = 1,
    Utf8(&'a Utf8String) = 2,
}

pub type ReleaseBytes = unsafe extern "C" fn(owner: *mut c_void);

/// Inline bytes follow BytesObject; owned blocks use the rt allocator.
#[repr(C, u32)]
pub enum BytesSource {
    Inline = 0,
    Owned { capacity: usize } = 1,
    External(ExternalBytes) = 2,
    Detached = BYTES_DETACHED,
    /// A SharedArrayBuffer's block (one holder of an `Arc`; lith-runtime object/shared.rs): released like `External`,
    /// but never detached or transferred, and a structured clone shares it. The variant, not the release function's
    /// address, identifies shared bytes (function addresses are not unique).
    Shared(ExternalBytes) = 4,
}

#[repr(C, u32)]
pub enum ArrayVariant<'a> {
    Value(&'a ArrayObject<Value>) = 0,
    Number(&'a ArrayObject<JsFloat>) = 1,
}

/// Invocation writes either a result (OK) or the original thrown value (EXCEPTION).
pub type Trampoline = unsafe extern "C" fn(
    iso: *mut Isolate,
    receiver: Value,
    args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status;

pub type MemberGetter = unsafe extern "C" fn(iso: *mut Isolate, receiver: Value) -> Value;
pub type MemberSetter = unsafe extern "C" fn(iso: *mut Isolate, receiver: Value, value: Value) -> Value;

/// Low word = slot, high word = generation; zero is invalid.
#[repr(transparent)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PortId(pub u64);

#[repr(C, u32)]
pub enum Payload {
    Immediate(Immediate) = 0,
    Bytes(ExternalBytes) = 1,
    Detached(DetachedHandle) = 2,
}
/// One Arc strong count. Only shared_retain may duplicate ownership.
#[repr(transparent)]
pub struct SharedBlockHandle(pub *const c_void);
impl SharedBlockHandle {
    /// For borrow/shared_retain parameters only. Does not transfer a count.
    pub fn borrowed(&self) -> Self { Self(self.0) }
}

/// Linear ownership token; intentionally neither Copy nor Clone.
#[repr(transparent)]
pub struct DetachedHandle(pub *mut Detached);

// Opaque past its ABI head and !Send/!Sync by default. The safe layer controls ownership/thread access.

#[repr(C)]
pub struct IsolateReference {
    _private: [u8; 0],
    _marker: core::marker::PhantomData<*mut ()>,
}
/// An `IsolateReference` the callee consumes (releases). Same ABI as `*mut IsolateReference`; the distinct name tells
/// the compiler that the argument is linear, like `DetachedHandle`: it zeroes the boxed handle and refuses a zero one.
pub type OwnedIsolateReference = *mut IsolateReference;
/// The header of lith-core's Node-API state of one isolate: the
/// runtime stores it (`lithrt_isolate_set_napi`) and calls `teardown` exactly once, on the owner thread with the isolate
/// current, before it destroys the heap; the callee owns and frees the whole state. Compiled code never sees it.
#[repr(C)]
pub struct NapiHook {
    pub teardown: unsafe extern "C" fn(iso: *mut Isolate, hook: *mut NapiHook),
    /// Called on the owner thread after collection, with no program frame or heap borrow.
    pub drain: unsafe extern "C" fn(hook: *mut NapiHook),
}
#[repr(C)]
pub struct Detached {
    _private: [u8; 0],
    _marker: core::marker::PhantomData<*mut ()>,
}
#[repr(C)]
pub struct Heap {
    _private: [u8; 0],
    _marker: core::marker::PhantomData<*mut ()>,
}
/// Thin raw object address, including for DST allocations (metadata stays in headers).
#[repr(transparent)]
pub struct ObjectPtr<T: ?Sized>(pub *mut ObjectHeader, pub core::marker::PhantomData<*mut T>);
impl<T: ?Sized> Copy for ObjectPtr<T> {}
impl<T: ?Sized> Clone for ObjectPtr<T> {
    #[inline]
    fn clone(&self) -> Self {
        *self
    }
}
impl<T: ?Sized> ObjectPtr<T> {
    #[inline]
    pub const fn null() -> Self {
        Self(core::ptr::null_mut(), core::marker::PhantomData)
    }
    #[inline]
    pub const fn from_header(p: *mut ObjectHeader) -> Self {
        Self(p, core::marker::PhantomData)
    }
    #[inline]
    pub fn value(self) -> Value {
        Value::from_ptr(self.0)
    }
}

/// Storage for `TableObject.index`: lith-runtime keeps its `hashbrown::HashTable<u32>` here. Opaque to every other
/// party — the compiler and the platform crates only reach tables through `lithrt_table_*` calls, and the runtime's
/// inlinable bodies come from the same compile as the rest of the runtime — so only the size and alignment are ABI;
/// lith-runtime asserts at compile time that its table fits. (Until 2026-12 the field was a `#[repr(C)]` patched
/// hashbrown with a fixed group width.)
#[repr(C, align(8))]
pub struct TableIndex(pub [u64; 4]);

pub type NativeVisitFn = unsafe extern "C" fn(*mut core::ffi::c_void, *mut Value);
pub type NativeTraceFn =
    unsafe extern "C" fn(*mut NativeObject, *mut core::ffi::c_void, NativeVisitFn);
pub type NativeDropFn = unsafe extern "C" fn(*mut NativeObject);
pub type NativeCallFn =
    unsafe extern "C" fn(*mut Isolate, *mut NativeObject, *const Value, u32, *mut Value) -> Status;

#[inline]
pub const fn hash_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
    let mut i = 0;
    while i < bytes.len() {
        hash = (hash ^ bytes[i] as u64).wrapping_mul(0x100000001b3);
        i += 1;
    }
    hash
}
#[inline]
pub const fn calculate_layout_hash() -> u64 {
    hash_layouts(ABI_LAYOUTS)
}

pub const fn hash_layouts(rows: LayoutRows) -> u64 {
    let mut hash = hash_bytes(0xcbf29ce484222325, b"lith-abi-v2");
    let mut i = 0;
    while i < rows.len() {
        let (name, size, align, fields, dst) = rows[i];
        hash = hash_bytes(hash, name.as_bytes());
        hash = hash_bytes(hash, &(size as u64).to_le_bytes());
        hash = hash_bytes(hash, &(align as u64).to_le_bytes());
        hash = hash_bytes(hash, &[dst as u8]);
        let mut j = 0;
        while j < fields.len() {
            hash = hash_bytes(hash, fields[j].0.as_bytes());
            hash = hash_bytes(hash, &(fields[j].1 as u64).to_le_bytes());
            j += 1;
        }
        i += 1;
    }
    // Encodings are as binding as physical offsets.
    hash = hash_bytes(hash, include_bytes!("abi.gen.rs"));
    hash = hash_bytes(hash, include_bytes!("entries.rs"));
    hash = hash_bytes(hash, include_bytes!("types.rs"));
    hash
}

/// Compiler-generated direct entries. Both pointers belong to the calling image.
/// Completion(undefined, _, _) creates a Promise. Otherwise it settles that Promise.
/// The version of the three types below and of what their functions promise. The other declaration is `tokio::runtime::hosted` in the patch of
/// Tokio for native modules; the build of a module compares the two.
pub const TOKIO_HOST_VERSION: u32 = 1;
/// Work of a module's Tokio for a thread of the runtime. `call` is called exactly once: with `true` to do it, with `false` if it never will be.
#[repr(C)]
pub struct TokioJob {
    pub a: *mut c_void,
    pub b: *mut c_void,
    pub call: unsafe extern "C" fn(a: *mut c_void, b: *mut c_void, run: bool),
}
/// The driver of a module's Tokio. `turn` never waits, and returns the nanoseconds until the next turn is due: 0 for at once,
/// `TOKIO_TURN_NEVER` if only the descriptor tells, `TOKIO_TURN_STOP` after the end. `release` is called once, last.
#[repr(C)]
pub struct TokioPump {
    pub data: *mut c_void,
    pub turn: unsafe extern "C" fn(data: *mut c_void) -> u64,
    pub release: unsafe extern "C" fn(data: *mut c_void),
}
pub const TOKIO_TURN_NEVER: u64 = u64::MAX;
pub const TOKIO_TURN_STOP: u64 = u64::MAX - 1;
/// What the runtime does for the Tokio of a module. Any thread may call each function.
#[repr(C)]
pub struct TokioHost {
    pub version: u32,
    /// How many threads poll tasks.
    pub workers: u32,
    /// A short job on a thread that polls tasks. `later`: after what waits there already, sockets and timers included.
    pub run: extern "C" fn(TokioJob, later: bool),
    pub run_blocking: extern "C" fn(TokioJob),
    /// Here and now, on a thread that polls tasks and that the job may block.
    pub block_in_place: extern "C" fn(TokioJob),
    /// Turns the pump when the descriptor (epoll, kqueue) is readable or the next turn is due. `false` if it cannot.
    pub drive: extern "C" fn(fd: i32, TokioPump) -> bool,
}

pub type NativeCompletion = unsafe extern "C" fn(*mut Isolate, Value, Value, Value) -> Value;
pub type NativeProjection = unsafe extern "C" fn(*mut Isolate, *const u8) -> Value;
