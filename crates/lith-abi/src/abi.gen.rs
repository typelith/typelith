// lith-formal sha256 78696046f624b2a60abe22658026812a61d73f356f0bd173f5b2dd8d1b9ac0ea
// Generated from LithFormal/AbiSpec.lean; edit the specification.
#[cfg(target_pointer_width = "64")]
pub type JsFloat = f64;
#[cfg(target_pointer_width = "32")]
pub type JsFloat = f32;
pub const TYPE_NONE: TypeId = TypeId(0);
pub const TYPE_ASCII_STRING: TypeId = TypeId(1);
pub const TYPE_UTF16_STRING: TypeId = TypeId(2);
pub const TYPE_UTF8_STRING: TypeId = TypeId(3);
pub const TYPE_VALUE_ARRAY: TypeId = TypeId(4);
pub const TYPE_NUMBER_ARRAY: TypeId = TypeId(5);
pub const TYPE_BOXED_I32: TypeId = TypeId(6);
pub const TYPE_CAPTURED_VALUE: TypeId = TypeId(12);
pub const TYPE_ARRAY_STORAGE: TypeId = TypeId(13);
pub const TYPE_CAPTURED_SCALAR: TypeId = TypeId(14);
pub const TYPE_BOXED_I64: TypeId = TypeId(14);
pub const HF_READ_ONLY: u32 = 16777216;
pub const HF_HAS_WEAK: u32 = 33554432;
pub const HF_LARGE_BLOCK: u32 = 67108864;
pub const HF_SHARED_ASCII: u32 = 134217728;
pub const HF_IN_ZCT: u32 = 268435456;
pub const HF_NUMBERED: u32 = 536870912;
pub const HF_STATIC: u32 = 1073741824;
pub const OBJECT_EXT_SLOT: u32 = 0;
pub const OBJECT_FIRST_FIELD: u32 = 1;
pub const VAL_NULL: Value = Value(0);
#[cfg(target_pointer_width = "64")]
pub const VAL_UNDEFINED: Value = Value(1);
#[cfg(target_pointer_width = "32")]
pub const VAL_UNDEFINED: Value = Value(4);
#[cfg(target_pointer_width = "64")]
pub const VAL_FALSE: Value = Value(2);
#[cfg(target_pointer_width = "32")]
pub const VAL_FALSE: Value = Value(8);
#[cfg(target_pointer_width = "64")]
pub const VAL_TRUE: Value = Value(3);
#[cfg(target_pointer_width = "32")]
pub const VAL_TRUE: Value = Value(12);
#[cfg(target_pointer_width = "64")]
pub const VAL_EXCEPTION: Value = Value(4);
#[cfg(target_pointer_width = "32")]
pub const VAL_EXCEPTION: Value = Value(16);
#[cfg(target_pointer_width = "64")]
pub const VAL_HOLE: Value = Value(5);
#[cfg(target_pointer_width = "32")]
pub const VAL_HOLE: Value = Value(20);
pub const HEAP_REF_MIN: u64 = 4096;
pub const DOUBLE_OFFSET: u64 = 562949953421312;
pub const CANONICAL_NAN: u64 = 9221120237041090560;
pub const F32_CANONICAL_NAN: u32 = 2143289344;
pub const VAL32_TAG_MASK: u32 = 3;
pub const VAL32_SMI_TAG: u32 = 2;
pub const VAL32_FLOAT_TAG: u32 = 1;
pub const VAL32_SMI_SHIFT: u32 = 2;
pub const EXCEPTION_F64_BITS: u64 = 9219113275041447937;
pub const TYPE_ID_MASK: u32 = 16777215;
pub const IMMORTAL_COUNT: u32 = 1073741824;
pub const ARRAY_EMPTY_INLINE_CAP: u32 = 3;
pub const ARRAY_INLINE_MAX: u32 = 32;
pub const TYPE_OPAQUE: TypeId = TypeId(16);
pub const TYPE_MAP: TypeId = TypeId(17);
pub const TYPE_SET: TypeId = TypeId(18);
pub const TYPE_RECORD: TypeId = TypeId(19);
pub const TYPE_BIGINT: TypeId = TypeId(20);
pub const TYPE_FIRST_GENERATED: TypeId = TypeId(21);
pub const TYPE_BYTES: TypeId = TypeId(15);
pub const BIRTH_REGISTER_ZCT: u32 = 0;
pub const BIRTH_SKIP_ZCT: u32 = 1;
pub const COLLECT_ZERO_COUNT: u32 = 0;
pub const COLLECT_FULL: u32 = 2;
pub const MEMBER_READONLY: u32 = 1;
pub const MEMBER_METHOD: u32 = 2;
pub const MEMBER_GETTER: u32 = 4;
pub const MEMBER_SETTER: u32 = 8;
pub const TABLE_KIND_DEFAULT: u32 = 17;
pub const TABLE_KIND_SET: u32 = 18;
pub const STATUS_ABORTED: u32 = 3;
pub const BYTES_DETACHED: u32 = 3;
pub const OWN_ABSENT: u32 = 0;
pub const OWN_DATA: u32 = 1;
pub const OWN_GETTER: u32 = 2;
pub const OWN_SETTER: u32 = 4;
pub const OWN_NOT_OBJECT: u32 = 8;
pub const OWN_INHERITED: u32 = 16;
pub const ATOMIC_STORE: u32 = 0;
pub const ATOMIC_ADD: u32 = 1;
pub const ATOMIC_SUB: u32 = 2;
pub const ATOMIC_AND: u32 = 3;
pub const ATOMIC_OR: u32 = 4;
pub const ATOMIC_XOR: u32 = 5;
pub const ATOMIC_EXCHANGE: u32 = 6;
pub const PORT_ONCE: u32 = 1;
pub const PORT_KEEP_ALIVE: u32 = 2;
pub const MESSAGE_PORT: PortId = PortId(1);
pub const MESSAGE_ERROR_PORT: PortId = PortId(2);
pub const SIGNAL_PORT: PortId = PortId(3);
pub const IDLE_PORT: PortId = PortId(5);
pub const FIRST_DYNAMIC_PORT: u32 = 64;
pub const MEMBER_REFLECT: u32 = 16;
pub const MEMBER_NON_ENUMERABLE: u32 = 32;
pub const MEMBER_STDLIB_GLOBAL: u32 = 64;
pub const MEMBER_NON_CONFIGURABLE: u32 = 128;
pub const MEMBER_HIDDEN: u32 = 256;
pub const MEMBER_GLOBAL: u32 = 512;
pub const MEMBER_INHERITED: u32 = 1024;
pub const TYPE_FLAG_ANONYMOUS: u32 = 1;
pub const TYPE_FLAG_INHERITED_SLOTS: u32 = 2;
pub const TYPE_STD_BRAND_SHIFT: u32 = 2;
pub const TYPE_STD_BRAND_MASK: u32 = 60;
pub const FUNCTION_OWN_PROTOTYPE: u32 = 8;
pub const FUNCTION_CLASS: u32 = 16;
pub const TYPE_NATIVE_FUNCTION: TypeId = TypeId(16777214);
pub const NATIVE_SEND: u32 = 1;
pub const BIGINT_HEAP_TAG: u64 = 1;
pub const BIGINT_OP_ADD: u32 = 0;
pub const BIGINT_OP_SUB: u32 = 1;
pub const BIGINT_OP_MUL: u32 = 2;
pub const BIGINT_OP_DIV: u32 = 3;
pub const BIGINT_OP_REM: u32 = 4;
pub const BIGINT_OP_POW: u32 = 5;
pub const BIGINT_OP_AND: u32 = 6;
pub const BIGINT_OP_OR: u32 = 7;
pub const BIGINT_OP_XOR: u32 = 8;
pub const BIGINT_OP_SHL: u32 = 9;
pub const BIGINT_OP_SAR: u32 = 10;
pub const BIGINT_OP_NEG: u32 = 0;
pub const BIGINT_OP_NOT: u32 = 1;
pub const BIGINT_MAX_BITS: u64 = 1073741824;
pub const STATUS_OK: Status = Status(0);
pub const STATUS_EXCEPTION: Status = Status(1);
pub const STATUS_DONE: Status = Status(2);
pub const STATUS_CANCELLED: Status = Status(3);
pub const STATUS_OVERFLOW: Status = Status(4);
pub const STATUS_CLOSED: Status = Status(5);
pub const STATUS_INVALID_ARGUMENT: Status = Status(6);
pub const STATUS_OUT_OF_MEMORY: Status = Status(7);
pub const STATUS_DATA_CLONE_ERROR: Status = Status(8);
pub const REFERENCE_SCOPE_CURRENT: u32 = 0;
pub const REFERENCE_SCOPE_CLOSED: u32 = 1;
pub const REFERENCE_SCOPE_FOREIGN: u32 = 2;
pub const INSPECT_TSX: u32 = 1;
pub const INSPECT_COROUTINE: u32 = 2;
pub const INSPECT_RAISED: u32 = 2147483648;
pub const INSPECT_CHAINS: u8 = 1;
pub const INSPECT_STATEMENTS: u8 = 2;
pub const HOT_MAGIC: u64 = 3554553177771886924;
pub const HOT_COMMIT: u64 = 2;
pub const MAIN_ISOLATE_ONLY: u64 = 1;
pub const SEG_EH_FRAME: u8 = 8;
pub const SEG_DWARF: u8 = 16;
pub const HOT_APPLIED: u64 = 0;
pub const HOT_RESTART_ISOLATES: u64 = 1;
pub const HOT_ABORTED_TYPES: u64 = 2;
pub const HOT_ABORTED_IMAGE: u64 = 3;
pub const HOT_ABORTED_INIT: u64 = 4;
pub const STD_TYPED_ARRAY_BUFFER_SLOT: usize = 1;
pub const STD_TYPED_ARRAY_OFFSET_SLOT: usize = 3;
pub const STD_TYPED_ARRAY_LENGTH_SLOT: usize = 4;
pub const STD_BUFFER_STATE_SLOT: usize = 1;
pub const STD_BUFFER_STATE_TOKEN_SLOT: usize = 1;
pub const STACK_SENTINEL: u32 = 1398033152;
pub const STD_BRAND_TYPED_ARRAY: u32 = 1;
pub const STD_BRAND_DATE: u32 = 2;
pub const STD_BRAND_REGEXP: u32 = 3;
pub const STD_BRAND_PROMISE: u32 = 4;
pub const STD_BRAND_WEAK_MAP: u32 = 5;
pub const STD_BRAND_WEAK_REF: u32 = 6;
pub const STD_BRAND_FINALIZATION_REGISTRY: u32 = 7;
pub const STD_BRAND_ARRAY_BUFFER: u32 = 8;
pub const STD_BRAND_MAP: u32 = 9;
pub const STD_BRAND_SET: u32 = 10;
pub const STD_BRAND_WEAK_SET: u32 = 11;
pub const STD_BRAND_SHARED_ARRAY_BUFFER: u32 = 12;
pub const STD_BRAND_DATA_VIEW: u32 = 13;
pub const STD_BRAND_STD_STATE: u32 = 14;
pub const STD_BRAND_ERROR: u32 = 15;
pub const RUNTIME_SYMBOL_SIZE: u32 = 24;
pub const OFF_RUNTIME_SYMBOL_NAME: u32 = 0;
pub const OFF_RUNTIME_SYMBOL_NAME_LEN: u32 = 8;
pub const OFF_RUNTIME_SYMBOL_ADDRESS: u32 = 16;
#[cfg(target_pointer_width = "64")]
pub const RUNTIME_SYMBOLS_SIZE: u32 = 24;
#[cfg(target_pointer_width = "32")]
pub const RUNTIME_SYMBOLS_SIZE: u32 = 16;
pub const OFF_RUNTIME_SYMBOLS_COUNT: u32 = 0;
pub const OFF_RUNTIME_SYMBOLS_ROWS: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_RUNTIME_SYMBOLS_PLATFORM: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const OFF_RUNTIME_SYMBOLS_PLATFORM: u32 = 12;
pub const OFF_TYPE_AND_FLAGS: u32 = 4;
pub const OFF_SLOTS: u32 = 8;
pub const OFF_ARRAY_LENGTH: u32 = 8;
pub const OFF_STRING_LENGTH: u32 = 8;
pub const OFF_ARRAY_DATA: u32 = 16;
pub const OFF_CLOSURE_CODE: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_CLOSURE_EXT: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const OFF_CLOSURE_EXT: u32 = 12;
#[cfg(target_pointer_width = "64")]
pub const OFF_CLOSURE_SLOTS: u32 = 24;
#[cfg(target_pointer_width = "32")]
pub const OFF_CLOSURE_SLOTS: u32 = 16;
pub const OFF_BOX_VALUE: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_ISOLATE_STACK_LIMIT: u32 = 8;
#[cfg(target_pointer_width = "32")]
pub const OFF_ISOLATE_STACK_LIMIT: u32 = 4;
#[cfg(target_pointer_width = "64")]
pub const OFF_ISOLATE_IMAGES: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const OFF_ISOLATE_IMAGES: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_ISOLATE_HEAP: u32 = 24;
#[cfg(target_pointer_width = "32")]
pub const OFF_ISOLATE_HEAP: u32 = 12;
pub const OFF_BYTES_DATA: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_BYTES_LENGTH: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const OFF_BYTES_LENGTH: u32 = 12;
pub const OFF_HOT_SYMBOL_NAME_LEN: u32 = 8;
pub const OFF_HOT_SYMBOL_ADDRESS: u32 = 16;
pub const HOT_SYMBOL_SIZE: u32 = 24;
pub const OFF_HOT_TABLE_SYMBOLS: u32 = 8;
pub const HOT_TABLE_SIZE: u32 = 16;
#[cfg(target_pointer_width = "64")]
pub const OFF_IDLE_ISOLATES: u32 = 8;
#[cfg(target_pointer_width = "32")]
pub const OFF_IDLE_ISOLATES: u32 = 4;
#[cfg(target_pointer_width = "64")]
pub const OFF_INSPECT_FRAME_FUNCTION: u32 = 8;
#[cfg(target_pointer_width = "32")]
pub const OFF_INSPECT_FRAME_FUNCTION: u32 = 4;
#[cfg(target_pointer_width = "64")]
pub const OFF_INSPECT_FRAME_COROUTINE: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const OFF_INSPECT_FRAME_COROUTINE: u32 = 8;
#[cfg(target_pointer_width = "64")]
pub const OFF_INSPECT_FRAME_DETAIL: u32 = 24;
#[cfg(target_pointer_width = "32")]
pub const OFF_INSPECT_FRAME_DETAIL: u32 = 12;
#[cfg(target_pointer_width = "64")]
pub const OFF_INSPECT_FRAME_SITE: u32 = 28;
#[cfg(target_pointer_width = "32")]
pub const OFF_INSPECT_FRAME_SITE: u32 = 16;
#[cfg(target_pointer_width = "64")]
pub const INSPECT_FRAME_SIZE: u32 = 32;
#[cfg(target_pointer_width = "32")]
pub const INSPECT_FRAME_SIZE: u32 = 20;
#[cfg(target_pointer_width = "64")]
pub const OFF_INSPECT_TOP: u32 = 8;
#[cfg(target_pointer_width = "32")]
pub const OFF_INSPECT_TOP: u32 = 4;
#[cfg(target_pointer_width = "64")]
pub const IDLE_CONTEXT_SIZE: u32 = 16;
#[cfg(target_pointer_width = "32")]
pub const IDLE_CONTEXT_SIZE: u32 = 8;
pub const CLOSURE_PREFIX_SLOTS: u32 = 2;
#[cfg(target_pointer_width = "64")]
pub const BIGINT_PREFIX_SLOTS: u32 = 1;
#[cfg(target_pointer_width = "32")]
pub const BIGINT_PREFIX_SLOTS: u32 = 2;
#[allow(non_upper_case_globals)]
impl SlotKind {
    pub const Value: Self = Self(0);
    pub const Float64: Self = Self(1);
    pub const Boolean: Self = Self(2);
    pub const Int32: Self = Self(3);
    pub const None: Self = Self(4);
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObjectKind {
    Builtin = 0,
    Object = 1,
    Closure = 3,
    Globals = 4,
    Native = 5,
}
#[repr(C)]
#[derive(Clone, Copy)]
pub struct ObjectHeader {
    pub ref_count: u32,
    pub type_and_flags: u32,
}
const _: () = {
    assert!(core::mem::size_of::<ObjectHeader>() == 8);
    assert!(core::mem::align_of::<ObjectHeader>() == 4);
    assert!(core::mem::offset_of!(ObjectHeader, ref_count) == 0);
    assert!(core::mem::offset_of!(ObjectHeader, type_and_flags) == 4);
};

/// Default is a DST; zero-length instantiations describe its allocation prefix.
#[repr(C)]
pub struct SlotObject<S: ?Sized = [Slot]> {
    pub header: ObjectHeader,
    pub slots: S,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<SlotObject<[Slot; 0]>>() == 8);
    assert!(core::mem::align_of::<SlotObject<[Slot; 0]>>() == 8);
    assert!(core::mem::offset_of!(SlotObject<[Slot; 0]>, header) == 0);
    assert!(core::mem::offset_of!(SlotObject<[Slot; 0]>, slots) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<SlotObject<[Slot; 0]>>() == 8);
    assert!(core::mem::align_of::<SlotObject<[Slot; 0]>>() == 4);
    assert!(core::mem::offset_of!(SlotObject<[Slot; 0]>, header) == 0);
    assert!(core::mem::offset_of!(SlotObject<[Slot; 0]>, slots) == 8);
};

/// Callable object. Every caller (compiled code, `lithrt_call`) jumps straight to `code`: a compiled closure stores its
/// `@lith_cthunk.*` adapter (a link-time relocation), a Rust function (`TYPE_NATIVE_FUNCTION`) stores
/// `lithrt_native_closure_entry` with its `NativeObject` in `slots[0]`. Metadata of an `ObjectKind::Closure` row describes
/// the words after the header as for `SlotObject`: slot 0 is `code` (declare it `SlotKind::None`; the collector never reads
/// it as a Value), slot 1 is the own-property extension Value, and slot `i >= 2` is `slots[i - 2]`.
/// `lithrt_call` (receiver `VAL_UNDEFINED`) calls a Rust function's vtable directly and returns its status unchanged;
/// compiled code jumps to `code`, where a bare failure status becomes a pending exception. Known gap: that exception is
/// a message string, not an `Error` object.
/// Default is a DST; zero-length instantiations describe its allocation prefix.
#[repr(C)]
pub struct ClosureObject<S: ?Sized = [Slot]> {
    pub header: ObjectHeader,
    pub code: ClosureEntryFn,
    pub ext: Value,
    pub slots: S,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<ClosureObject<[Slot; 0]>>() == 24);
    assert!(core::mem::align_of::<ClosureObject<[Slot; 0]>>() == 8);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, header) == 0);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, code) == 8);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, ext) == 16);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, slots) == 24);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<ClosureObject<[Slot; 0]>>() == 16);
    assert!(core::mem::align_of::<ClosureObject<[Slot; 0]>>() == 4);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, header) == 0);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, code) == 8);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, ext) == 12);
    assert!(core::mem::offset_of!(ClosureObject<[Slot; 0]>, slots) == 16);
};

/// length: UTF-16 code-unit length for all three representations.
#[repr(C)]
pub struct StringHeader {
    pub header: ObjectHeader,
    pub length: u32,
    pub hash: u32,
}
const _: () = {
    assert!(core::mem::size_of::<StringHeader>() == 16);
    assert!(core::mem::align_of::<StringHeader>() == 4);
    assert!(core::mem::offset_of!(StringHeader, header) == 0);
    assert!(core::mem::offset_of!(StringHeader, length) == 8);
    assert!(core::mem::offset_of!(StringHeader, hash) == 12);
};

#[repr(C)]
pub struct AsciiString<B: ?Sized = [u8]> {
    pub prefix: StringHeader,
    pub bytes: B,
}
const _: () = {
    assert!(core::mem::size_of::<AsciiString<[u8; 0]>>() == 16);
    assert!(core::mem::align_of::<AsciiString<[u8; 0]>>() == 4);
    assert!(core::mem::offset_of!(AsciiString<[u8; 0]>, prefix) == 0);
    assert!(core::mem::offset_of!(AsciiString<[u8; 0]>, bytes) == 16);
};

#[repr(C)]
pub struct Utf16String<U: ?Sized = [u16]> {
    pub prefix: StringHeader,
    pub units: U,
}
const _: () = {
    assert!(core::mem::size_of::<Utf16String<[u16; 0]>>() == 16);
    assert!(core::mem::align_of::<Utf16String<[u16; 0]>>() == 4);
    assert!(core::mem::offset_of!(Utf16String<[u16; 0]>, prefix) == 0);
    assert!(core::mem::offset_of!(Utf16String<[u16; 0]>, units) == 16);
};

/// utf16: Thin pointer to a Utf16String allocation, null until materialized.
#[repr(C)]
pub struct Utf8String<B: ?Sized = [u8]> {
    pub prefix: StringHeader,
    pub byte_length: u32,
    pub reserved: u32,
    pub utf16: ObjectPtr<StringHeader>,
    pub bytes: B,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<Utf8String<[u8; 0]>>() == 32);
    assert!(core::mem::align_of::<Utf8String<[u8; 0]>>() == 8);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, prefix) == 0);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, byte_length) == 16);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, reserved) == 20);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, utf16) == 24);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, bytes) == 32);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<Utf8String<[u8; 0]>>() == 28);
    assert!(core::mem::align_of::<Utf8String<[u8; 0]>>() == 4);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, prefix) == 0);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, byte_length) == 16);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, reserved) == 20);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, utf16) == 24);
    assert!(core::mem::offset_of!(Utf8String<[u8; 0]>, bytes) == 28);
};

#[repr(C)]
pub struct ExternalBytes {
    pub data: *mut u8,
    pub length: usize,
    pub owner: *mut c_void,
    pub release: Option<ReleaseBytes>,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<ExternalBytes>() == 32);
    assert!(core::mem::align_of::<ExternalBytes>() == 8);
    assert!(core::mem::offset_of!(ExternalBytes, data) == 0);
    assert!(core::mem::offset_of!(ExternalBytes, length) == 8);
    assert!(core::mem::offset_of!(ExternalBytes, owner) == 16);
    assert!(core::mem::offset_of!(ExternalBytes, release) == 24);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<ExternalBytes>() == 16);
    assert!(core::mem::align_of::<ExternalBytes>() == 4);
    assert!(core::mem::offset_of!(ExternalBytes, data) == 0);
    assert!(core::mem::offset_of!(ExternalBytes, length) == 4);
    assert!(core::mem::offset_of!(ExternalBytes, owner) == 8);
    assert!(core::mem::offset_of!(ExternalBytes, release) == 12);
};

#[repr(C)]
pub struct BytesObject {
    pub header: ObjectHeader,
    pub data: *mut u8,
    pub length: usize,
    pub source: BytesSource,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<BytesObject>() == 64);
    assert!(core::mem::align_of::<BytesObject>() == 8);
    assert!(core::mem::offset_of!(BytesObject, header) == 0);
    assert!(core::mem::offset_of!(BytesObject, data) == 8);
    assert!(core::mem::offset_of!(BytesObject, length) == 16);
    assert!(core::mem::offset_of!(BytesObject, source) == 24);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<BytesObject>() == 36);
    assert!(core::mem::align_of::<BytesObject>() == 4);
    assert!(core::mem::offset_of!(BytesObject, header) == 0);
    assert!(core::mem::offset_of!(BytesObject, data) == 8);
    assert!(core::mem::offset_of!(BytesObject, length) == 12);
    assert!(core::mem::offset_of!(BytesObject, source) == 16);
};

/// storage: Null for inline storage; otherwise the TYPE_ARRAY_STORAGE owner.
#[repr(C)]
pub struct ArrayObject<T> {
    pub header: ObjectHeader,
    pub length: u32,
    pub capacity: u32,
    pub data: *mut T,
    pub storage: ObjectPtr<ObjectHeader>,
    pub ext: Value,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<ArrayObject<Value>>() == 40);
    assert!(core::mem::align_of::<ArrayObject<Value>>() == 8);
    assert!(core::mem::offset_of!(ArrayObject<Value>, header) == 0);
    assert!(core::mem::offset_of!(ArrayObject<Value>, length) == 8);
    assert!(core::mem::offset_of!(ArrayObject<Value>, capacity) == 12);
    assert!(core::mem::offset_of!(ArrayObject<Value>, data) == 16);
    assert!(core::mem::offset_of!(ArrayObject<Value>, storage) == 24);
    assert!(core::mem::offset_of!(ArrayObject<Value>, ext) == 32);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<ArrayObject<Value>>() == 28);
    assert!(core::mem::align_of::<ArrayObject<Value>>() == 4);
    assert!(core::mem::offset_of!(ArrayObject<Value>, header) == 0);
    assert!(core::mem::offset_of!(ArrayObject<Value>, length) == 8);
    assert!(core::mem::offset_of!(ArrayObject<Value>, capacity) == 12);
    assert!(core::mem::offset_of!(ArrayObject<Value>, data) == 16);
    assert!(core::mem::offset_of!(ArrayObject<Value>, storage) == 20);
    assert!(core::mem::offset_of!(ArrayObject<Value>, ext) == 24);
};

#[repr(C)]
#[derive(Clone, Copy)]
pub struct TableEntry {
    pub key: Value,
    pub value: Value,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<TableEntry>() == 16);
    assert!(core::mem::align_of::<TableEntry>() == 8);
    assert!(core::mem::offset_of!(TableEntry, key) == 0);
    assert!(core::mem::offset_of!(TableEntry, value) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<TableEntry>() == 8);
    assert!(core::mem::align_of::<TableEntry>() == 4);
    assert!(core::mem::offset_of!(TableEntry, key) == 0);
    assert!(core::mem::offset_of!(TableEntry, value) == 4);
};

/// length: Used entry positions (including deleted ones), then allocated positions.
/// tombstone_count: Deleted entries below `length`: their key is VAL_HOLE (never a JS value) until compaction drops them.
/// index: The runtime's private hash index (empty and unallocated for small tables), see [`TableIndex`].
/// positions: Monotonic insertion positions survive compaction; one per entry.
#[repr(C)]
pub struct TableObject {
    pub header: ObjectHeader,
    pub seed: u64,
    pub entries: *mut TableEntry,
    pub length: u32,
    pub capacity: u32,
    pub size: u32,
    pub tombstone_count: u32,
    pub index: TableIndex,
    pub positions: *mut u64,
    pub next_position: u64,
    pub generation: u32,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<TableObject>() == 96);
    assert!(core::mem::align_of::<TableObject>() == 8);
    assert!(core::mem::offset_of!(TableObject, header) == 0);
    assert!(core::mem::offset_of!(TableObject, seed) == 8);
    assert!(core::mem::offset_of!(TableObject, entries) == 16);
    assert!(core::mem::offset_of!(TableObject, length) == 24);
    assert!(core::mem::offset_of!(TableObject, capacity) == 28);
    assert!(core::mem::offset_of!(TableObject, size) == 32);
    assert!(core::mem::offset_of!(TableObject, tombstone_count) == 36);
    assert!(core::mem::offset_of!(TableObject, index) == 40);
    assert!(core::mem::offset_of!(TableObject, positions) == 72);
    assert!(core::mem::offset_of!(TableObject, next_position) == 80);
    assert!(core::mem::offset_of!(TableObject, generation) == 88);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<TableObject>() == 96);
    assert!(core::mem::align_of::<TableObject>() == 8);
    assert!(core::mem::offset_of!(TableObject, header) == 0);
    assert!(core::mem::offset_of!(TableObject, seed) == 8);
    assert!(core::mem::offset_of!(TableObject, entries) == 16);
    assert!(core::mem::offset_of!(TableObject, length) == 20);
    assert!(core::mem::offset_of!(TableObject, capacity) == 24);
    assert!(core::mem::offset_of!(TableObject, size) == 28);
    assert!(core::mem::offset_of!(TableObject, tombstone_count) == 32);
    assert!(core::mem::offset_of!(TableObject, index) == 40);
    assert!(core::mem::offset_of!(TableObject, positions) == 72);
    assert!(core::mem::offset_of!(TableObject, next_position) == 80);
    assert!(core::mem::offset_of!(TableObject, generation) == 88);
};

/// Zero initializes a live iterator. next == u64::MAX is permanently exhausted.
/// On compaction, generation changes and index is restored using next.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct TableCursor {
    pub next: u64,
    pub index: u32,
    pub generation: u32,
}
const _: () = {
    assert!(core::mem::size_of::<TableCursor>() == 16);
    assert!(core::mem::align_of::<TableCursor>() == 8);
    assert!(core::mem::offset_of!(TableCursor, next) == 0);
    assert!(core::mem::offset_of!(TableCursor, index) == 8);
    assert!(core::mem::offset_of!(TableCursor, generation) == 12);
};

#[repr(C)]
pub struct CapturedValueObject {
    pub header: ObjectHeader,
    pub value: Value,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<CapturedValueObject>() == 16);
    assert!(core::mem::align_of::<CapturedValueObject>() == 8);
    assert!(core::mem::offset_of!(CapturedValueObject, header) == 0);
    assert!(core::mem::offset_of!(CapturedValueObject, value) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<CapturedValueObject>() == 12);
    assert!(core::mem::align_of::<CapturedValueObject>() == 4);
    assert!(core::mem::offset_of!(CapturedValueObject, header) == 0);
    assert!(core::mem::offset_of!(CapturedValueObject, value) == 8);
};

#[repr(C)]
pub struct CapturedScalarObject {
    pub header: ObjectHeader,
    pub value: Slot,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<CapturedScalarObject>() == 16);
    assert!(core::mem::align_of::<CapturedScalarObject>() == 8);
    assert!(core::mem::offset_of!(CapturedScalarObject, header) == 0);
    assert!(core::mem::offset_of!(CapturedScalarObject, value) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<CapturedScalarObject>() == 12);
    assert!(core::mem::align_of::<CapturedScalarObject>() == 4);
    assert!(core::mem::offset_of!(CapturedScalarObject, header) == 0);
    assert!(core::mem::offset_of!(CapturedScalarObject, value) == 8);
};

/// Immutable arbitrary-precision integer.
/// Magnitude in base 2^64, least significant limb first, no high zero limb;
/// zero has length 0 and sign 0. Compiled code holds small values unboxed
/// (BigReg, i128) and boxes into this object only for Value positions.
/// sign: 0 non-negative, 1 negative.
/// length: Number of limbs.
#[repr(C)]
pub struct BigIntObject<L: ?Sized = [u64]> {
    pub header: ObjectHeader,
    pub sign: u32,
    pub length: u32,
    pub limbs: L,
}
const _: () = {
    assert!(core::mem::size_of::<BigIntObject<[u64; 0]>>() == 16);
    assert!(core::mem::align_of::<BigIntObject<[u64; 0]>>() == 8);
    assert!(core::mem::offset_of!(BigIntObject<[u64; 0]>, header) == 0);
    assert!(core::mem::offset_of!(BigIntObject<[u64; 0]>, sign) == 8);
    assert!(core::mem::offset_of!(BigIntObject<[u64; 0]>, length) == 12);
    assert!(core::mem::offset_of!(BigIntObject<[u64; 0]>, limbs) == 16);
};

/// accepts: Compiled predicate for a declared Value field, including its erased primitive alternatives.
/// value: MEMBER_METHOD: the method value (the implementation's `.rodata` static closure); 0 when the program never reads this method as a value (the runtime then has no value for it).
/// getter: MEMBER_GETTER: the getter's selector entry. Without MEMBER_GETTER: a data property read through an entry (a native class field, read at its manifest offset). The result is VAL_EXCEPTION when it threw (the exception is pending).
/// setter: MEMBER_SETTER: the setter's selector entry (VAL_EXCEPTION when it threw).
#[repr(C)]
pub struct MemberInfo {
    pub name: ObjectPtr<StringHeader>,
    pub slot: u32,
    pub flags: u32,
    pub method: *const MethodInfo,
    pub accepts: Option<unsafe extern "C" fn(*mut Heap, Value) -> bool>,
    pub value: Value,
    pub getter: Option<MemberGetter>,
    pub setter: Option<MemberSetter>,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<MemberInfo>() == 56);
    assert!(core::mem::align_of::<MemberInfo>() == 8);
    assert!(core::mem::offset_of!(MemberInfo, name) == 0);
    assert!(core::mem::offset_of!(MemberInfo, slot) == 8);
    assert!(core::mem::offset_of!(MemberInfo, flags) == 12);
    assert!(core::mem::offset_of!(MemberInfo, method) == 16);
    assert!(core::mem::offset_of!(MemberInfo, accepts) == 24);
    assert!(core::mem::offset_of!(MemberInfo, value) == 32);
    assert!(core::mem::offset_of!(MemberInfo, getter) == 40);
    assert!(core::mem::offset_of!(MemberInfo, setter) == 48);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<MemberInfo>() == 32);
    assert!(core::mem::align_of::<MemberInfo>() == 4);
    assert!(core::mem::offset_of!(MemberInfo, name) == 0);
    assert!(core::mem::offset_of!(MemberInfo, slot) == 4);
    assert!(core::mem::offset_of!(MemberInfo, flags) == 8);
    assert!(core::mem::offset_of!(MemberInfo, method) == 12);
    assert!(core::mem::offset_of!(MemberInfo, accepts) == 16);
    assert!(core::mem::offset_of!(MemberInfo, value) == 20);
    assert!(core::mem::offset_of!(MemberInfo, getter) == 24);
    assert!(core::mem::offset_of!(MemberInfo, setter) == 28);
};

#[repr(C)]
pub struct MethodInfo {
    pub invoke: Trampoline,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<MethodInfo>() == 8);
    assert!(core::mem::align_of::<MethodInfo>() == 8);
    assert!(core::mem::offset_of!(MethodInfo, invoke) == 0);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<MethodInfo>() == 4);
    assert!(core::mem::align_of::<MethodInfo>() == 4);
    assert!(core::mem::offset_of!(MethodInfo, invoke) == 0);
};

#[repr(C)]
pub struct FunctionInfo {
    pub name: ObjectPtr<StringHeader>,
    pub length: u32,
    pub flags: u32,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<FunctionInfo>() == 16);
    assert!(core::mem::align_of::<FunctionInfo>() == 8);
    assert!(core::mem::offset_of!(FunctionInfo, name) == 0);
    assert!(core::mem::offset_of!(FunctionInfo, length) == 8);
    assert!(core::mem::offset_of!(FunctionInfo, flags) == 12);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<FunctionInfo>() == 12);
    assert!(core::mem::align_of::<FunctionInfo>() == 4);
    assert!(core::mem::offset_of!(FunctionInfo, name) == 0);
    assert!(core::mem::offset_of!(FunctionInfo, length) == 4);
    assert!(core::mem::offset_of!(FunctionInfo, flags) == 8);
};

/// name: The class name (a TYPE_FLAG_ANONYMOUS row — an object literal's class, a shape — has no JS class name). A closure row has
/// the name of the function's constructor (`Function`, `AsyncFunction` …), a FUNCTION_CLASS row that of the class it extends or null.
/// native_name: ObjectKind::Native: the lith-macros qualified type name lithrt_native_type finds the row by; null otherwise.
#[repr(C)]
pub struct TypeInfo {
    pub kind: ObjectKind,
    pub flags: u32,
    pub slot_count: u32,
    pub slot_kinds: *const SlotKind,
    pub name: ObjectPtr<StringHeader>,
    pub preorder: u32,
    pub preorder_end: u32,
    pub member_count: u32,
    pub static_count: u32,
    pub members: *const MemberInfo,
    pub statics: *const MemberInfo,
    pub function: *const FunctionInfo,
    pub native_name: ObjectPtr<StringHeader>,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<TypeInfo>() == 80);
    assert!(core::mem::align_of::<TypeInfo>() == 8);
    assert!(core::mem::offset_of!(TypeInfo, kind) == 0);
    assert!(core::mem::offset_of!(TypeInfo, flags) == 4);
    assert!(core::mem::offset_of!(TypeInfo, slot_count) == 8);
    assert!(core::mem::offset_of!(TypeInfo, slot_kinds) == 16);
    assert!(core::mem::offset_of!(TypeInfo, name) == 24);
    assert!(core::mem::offset_of!(TypeInfo, preorder) == 32);
    assert!(core::mem::offset_of!(TypeInfo, preorder_end) == 36);
    assert!(core::mem::offset_of!(TypeInfo, member_count) == 40);
    assert!(core::mem::offset_of!(TypeInfo, static_count) == 44);
    assert!(core::mem::offset_of!(TypeInfo, members) == 48);
    assert!(core::mem::offset_of!(TypeInfo, statics) == 56);
    assert!(core::mem::offset_of!(TypeInfo, function) == 64);
    assert!(core::mem::offset_of!(TypeInfo, native_name) == 72);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<TypeInfo>() == 52);
    assert!(core::mem::align_of::<TypeInfo>() == 4);
    assert!(core::mem::offset_of!(TypeInfo, kind) == 0);
    assert!(core::mem::offset_of!(TypeInfo, flags) == 4);
    assert!(core::mem::offset_of!(TypeInfo, slot_count) == 8);
    assert!(core::mem::offset_of!(TypeInfo, slot_kinds) == 12);
    assert!(core::mem::offset_of!(TypeInfo, name) == 16);
    assert!(core::mem::offset_of!(TypeInfo, preorder) == 20);
    assert!(core::mem::offset_of!(TypeInfo, preorder_end) == 24);
    assert!(core::mem::offset_of!(TypeInfo, member_count) == 28);
    assert!(core::mem::offset_of!(TypeInfo, static_count) == 32);
    assert!(core::mem::offset_of!(TypeInfo, members) == 36);
    assert!(core::mem::offset_of!(TypeInfo, statics) == 40);
    assert!(core::mem::offset_of!(TypeInfo, function) == 44);
    assert!(core::mem::offset_of!(TypeInfo, native_name) == 48);
};

#[repr(C)]
pub struct EntryInfo {
    pub name: ObjectPtr<StringHeader>,
    pub globals_type: TypeId,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<EntryInfo>() == 16);
    assert!(core::mem::align_of::<EntryInfo>() == 8);
    assert!(core::mem::offset_of!(EntryInfo, name) == 0);
    assert!(core::mem::offset_of!(EntryInfo, globals_type) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<EntryInfo>() == 8);
    assert!(core::mem::align_of::<EntryInfo>() == 4);
    assert!(core::mem::offset_of!(EntryInfo, name) == 0);
    assert!(core::mem::offset_of!(EntryInfo, globals_type) == 4);
};

#[repr(C)]
pub struct ProgramInfo {
    pub layout_hash: u64,
    pub types: *const TypeInfo,
    pub type_count: u32,
    pub entry_count: u32,
    pub entries: *const EntryInfo,
    pub platform_symbols: *const RuntimeSymbols,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<ProgramInfo>() == 40);
    assert!(core::mem::align_of::<ProgramInfo>() == 8);
    assert!(core::mem::offset_of!(ProgramInfo, layout_hash) == 0);
    assert!(core::mem::offset_of!(ProgramInfo, types) == 8);
    assert!(core::mem::offset_of!(ProgramInfo, type_count) == 16);
    assert!(core::mem::offset_of!(ProgramInfo, entry_count) == 20);
    assert!(core::mem::offset_of!(ProgramInfo, entries) == 24);
    assert!(core::mem::offset_of!(ProgramInfo, platform_symbols) == 32);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<ProgramInfo>() == 32);
    assert!(core::mem::align_of::<ProgramInfo>() == 8);
    assert!(core::mem::offset_of!(ProgramInfo, layout_hash) == 0);
    assert!(core::mem::offset_of!(ProgramInfo, types) == 8);
    assert!(core::mem::offset_of!(ProgramInfo, type_count) == 12);
    assert!(core::mem::offset_of!(ProgramInfo, entry_count) == 16);
    assert!(core::mem::offset_of!(ProgramInfo, entries) == 20);
    assert!(core::mem::offset_of!(ProgramInfo, platform_symbols) == 24);
};

#[repr(C)]
pub struct Message {
    pub port: PortId,
    pub status: Status,
    pub payload: Payload,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<Message>() == 56);
    assert!(core::mem::align_of::<Message>() == 8);
    assert!(core::mem::offset_of!(Message, port) == 0);
    assert!(core::mem::offset_of!(Message, status) == 8);
    assert!(core::mem::offset_of!(Message, payload) == 16);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<Message>() == 32);
    assert!(core::mem::align_of::<Message>() == 8);
    assert!(core::mem::offset_of!(Message, port) == 0);
    assert!(core::mem::offset_of!(Message, status) == 8);
    assert!(core::mem::offset_of!(Message, payload) == 12);
};

/// The globals example below uses 64-bit slots. For either ABI use `size_of::<Slot>() * i` bytes.
/// globals: Per-isolate module globals: the slot base (`&slots[0]`) of this isolate's `ObjectKind::Globals` object, so compiled code reaches global slot `i` with one load of this word plus `8 * i` (no call, no TLS). Set when the isolate is created and never changed; the Globals object itself is immortal and traced by the runtime as before.
/// stack_limit: The lowest stack address compiled code may enter a function at: the isolate thread's stack lower bound plus the runtime's reserve. Function entries compare their frame address with it (no call); below it is "call stack exhausted".
/// images: Per-isolate dev image global segments; image zero is `globals`.
/// heap: The isolate's heap starts here (REV4 R9): compiled code takes `iso + offset_of!(Isolate, heap)` as its `*mut Heap` (one GEP, no call); the runtime's own Isolate puts its Heap at this offset (checked there).
#[repr(C)]
pub struct Isolate {
    pub globals: *mut Slot,
    pub stack_limit: usize,
    pub images: *const *mut Slot,
    pub heap: Heap,
    _private: [u8; 0],
    _marker: core::marker::PhantomData<*mut ()>,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<Isolate>() == 24);
    assert!(core::mem::align_of::<Isolate>() == 8);
    assert!(core::mem::offset_of!(Isolate, globals) == 0);
    assert!(core::mem::offset_of!(Isolate, stack_limit) == 8);
    assert!(core::mem::offset_of!(Isolate, images) == 16);
    assert!(core::mem::offset_of!(Isolate, heap) == 24);
    assert!(core::mem::offset_of!(Isolate, _private) == 24);
    assert!(core::mem::offset_of!(Isolate, _marker) == 24);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<Isolate>() == 12);
    assert!(core::mem::align_of::<Isolate>() == 4);
    assert!(core::mem::offset_of!(Isolate, globals) == 0);
    assert!(core::mem::offset_of!(Isolate, stack_limit) == 4);
    assert!(core::mem::offset_of!(Isolate, images) == 8);
    assert!(core::mem::offset_of!(Isolate, heap) == 12);
    assert!(core::mem::offset_of!(Isolate, _private) == 12);
    assert!(core::mem::offset_of!(Isolate, _marker) == 12);
};

/// Native allocation prefix. Payload begins at the vtable's data_offset.
/// The vtable and all of its functions must outlive every instance.
#[repr(C)]
pub struct NativeObject {
    pub header: ObjectHeader,
    pub vtable: *const NativeVTable,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<NativeObject>() == 16);
    assert!(core::mem::align_of::<NativeObject>() == 8);
    assert!(core::mem::offset_of!(NativeObject, header) == 0);
    assert!(core::mem::offset_of!(NativeObject, vtable) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<NativeObject>() == 12);
    assert!(core::mem::align_of::<NativeObject>() == 4);
    assert!(core::mem::offset_of!(NativeObject, header) == 0);
    assert!(core::mem::offset_of!(NativeObject, vtable) == 8);
};

/// type_id: Rust-only identity and diagnostic name; never part of the TS type namespace.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct NativeVTable {
    pub type_id: *const core::ffi::c_void,
    pub type_name: *const u8,
    pub type_name_length: usize,
    pub size: usize,
    pub align: usize,
    pub data_offset: usize,
    pub flags: u32,
    pub trace: NativeTraceFn,
    pub drop: NativeDropFn,
    pub call: Option<NativeCallFn>,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<NativeVTable>() == 80);
    assert!(core::mem::align_of::<NativeVTable>() == 8);
    assert!(core::mem::offset_of!(NativeVTable, type_id) == 0);
    assert!(core::mem::offset_of!(NativeVTable, type_name) == 8);
    assert!(core::mem::offset_of!(NativeVTable, type_name_length) == 16);
    assert!(core::mem::offset_of!(NativeVTable, size) == 24);
    assert!(core::mem::offset_of!(NativeVTable, align) == 32);
    assert!(core::mem::offset_of!(NativeVTable, data_offset) == 40);
    assert!(core::mem::offset_of!(NativeVTable, flags) == 48);
    assert!(core::mem::offset_of!(NativeVTable, trace) == 56);
    assert!(core::mem::offset_of!(NativeVTable, drop) == 64);
    assert!(core::mem::offset_of!(NativeVTable, call) == 72);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<NativeVTable>() == 40);
    assert!(core::mem::align_of::<NativeVTable>() == 4);
    assert!(core::mem::offset_of!(NativeVTable, type_id) == 0);
    assert!(core::mem::offset_of!(NativeVTable, type_name) == 4);
    assert!(core::mem::offset_of!(NativeVTable, type_name_length) == 8);
    assert!(core::mem::offset_of!(NativeVTable, size) == 12);
    assert!(core::mem::offset_of!(NativeVTable, align) == 16);
    assert!(core::mem::offset_of!(NativeVTable, data_offset) == 20);
    assert!(core::mem::offset_of!(NativeVTable, flags) == 24);
    assert!(core::mem::offset_of!(NativeVTable, trace) == 28);
    assert!(core::mem::offset_of!(NativeVTable, drop) == 32);
    assert!(core::mem::offset_of!(NativeVTable, call) == 36);
};

/// Host table row for the JIT: one exported host symbol. Rows are sorted by name bytes.
#[repr(C)]
pub struct HotSymbol {
    pub name: *const u8,
    pub name_len: u64,
    pub address: *const u8,
}
const _: () = {
    assert!(core::mem::size_of::<HotSymbol>() == 24);
    assert!(core::mem::align_of::<HotSymbol>() == 8);
    assert!(core::mem::offset_of!(HotSymbol, name) == 0);
    assert!(core::mem::offset_of!(HotSymbol, name_len) == 8);
    assert!(core::mem::offset_of!(HotSymbol, address) == 16);
};

/// Host symbol table handed to the executor as the idle hook's `data`; immutable for the process lifetime.
#[repr(C)]
pub struct HotTable {
    pub count: u64,
    pub symbols: *const HotSymbol,
}
const _: () = {
    assert!(core::mem::size_of::<HotTable>() == 16);
    assert!(core::mem::align_of::<HotTable>() == 8);
    assert!(core::mem::offset_of!(HotTable, count) == 0);
    assert!(core::mem::offset_of!(HotTable, symbols) == 8);
};

/// What the runtime hands the idle hook at every idle point of the main isolate (lithrt_set_idle_hook): wake the main
/// isolate (from another thread), count the isolates running.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct IdleContext {
    pub wake: extern "C" fn(),
    pub isolates: extern "C" fn() -> u32,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<IdleContext>() == 16);
    assert!(core::mem::align_of::<IdleContext>() == 8);
    assert!(core::mem::offset_of!(IdleContext, wake) == 0);
    assert!(core::mem::offset_of!(IdleContext, isolates) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<IdleContext>() == 8);
    assert!(core::mem::align_of::<IdleContext>() == 4);
    assert!(core::mem::offset_of!(IdleContext, wake) == 0);
    assert!(core::mem::offset_of!(IdleContext, isolates) == 4);
};

/// Immutable name and code address bound by the MacroWorker JIT.
#[repr(C)]
pub struct RuntimeSymbol {
    pub name: *const u8,
    pub name_len: u64,
    pub address: *const u8,
}
const _: () = {
    assert!(core::mem::size_of::<RuntimeSymbol>() == 24);
    assert!(core::mem::align_of::<RuntimeSymbol>() == 8);
    assert!(core::mem::offset_of!(RuntimeSymbol, name) == 0);
    assert!(core::mem::offset_of!(RuntimeSymbol, name_len) == 8);
    assert!(core::mem::offset_of!(RuntimeSymbol, address) == 16);
};

#[repr(C)]
pub struct RuntimeSymbols {
    pub count: u64,
    pub rows: *const RuntimeSymbol,
    pub platform: *const RuntimeSymbols,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<RuntimeSymbols>() == 24);
    assert!(core::mem::align_of::<RuntimeSymbols>() == 8);
    assert!(core::mem::offset_of!(RuntimeSymbols, count) == 0);
    assert!(core::mem::offset_of!(RuntimeSymbols, rows) == 8);
    assert!(core::mem::offset_of!(RuntimeSymbols, platform) == 16);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<RuntimeSymbols>() == 16);
    assert!(core::mem::align_of::<RuntimeSymbols>() == 8);
    assert!(core::mem::offset_of!(RuntimeSymbols, count) == 0);
    assert!(core::mem::offset_of!(RuntimeSymbols, rows) == 8);
    assert!(core::mem::offset_of!(RuntimeSymbols, platform) == 12);
};

/// What the debugger knows of a function of a program built for it: static, one for each compiled body. Its texts are string
/// literals.
#[repr(C)]
pub struct InspectFunction {
    pub rows: *const StringHeader,
    pub module: *const StringHeader,
    pub name: *const StringHeader,
    pub image: u32,
    pub def: u32,
    pub line: u32,
    pub column: u32,
    pub flags: u32,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<InspectFunction>() == 48);
    assert!(core::mem::align_of::<InspectFunction>() == 8);
    assert!(core::mem::offset_of!(InspectFunction, rows) == 0);
    assert!(core::mem::offset_of!(InspectFunction, module) == 8);
    assert!(core::mem::offset_of!(InspectFunction, name) == 16);
    assert!(core::mem::offset_of!(InspectFunction, image) == 24);
    assert!(core::mem::offset_of!(InspectFunction, def) == 28);
    assert!(core::mem::offset_of!(InspectFunction, line) == 32);
    assert!(core::mem::offset_of!(InspectFunction, column) == 36);
    assert!(core::mem::offset_of!(InspectFunction, flags) == 40);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<InspectFunction>() == 32);
    assert!(core::mem::align_of::<InspectFunction>() == 4);
    assert!(core::mem::offset_of!(InspectFunction, rows) == 0);
    assert!(core::mem::offset_of!(InspectFunction, module) == 4);
    assert!(core::mem::offset_of!(InspectFunction, name) == 8);
    assert!(core::mem::offset_of!(InspectFunction, image) == 12);
    assert!(core::mem::offset_of!(InspectFunction, def) == 16);
    assert!(core::mem::offset_of!(InspectFunction, line) == 20);
    assert!(core::mem::offset_of!(InspectFunction, column) == 24);
    assert!(core::mem::offset_of!(InspectFunction, flags) == 28);
};

/// The record of a running function, in its own stack frame: linked at its entry, unlinked at each return. `detail` is the number
/// of what the debugger keeps for it, 0 at the entry. `site` is 1 + the statement it is at, or 0; INSPECT_RAISED is set in it
/// while an exception leaves the function it called. `coroutine` has a value only with INSPECT_COROUTINE.
#[repr(C)]
pub struct InspectFrame {
    pub previous: *mut InspectFrame,
    pub function: *const InspectFunction,
    pub coroutine: Value,
    pub detail: u32,
    pub site: u32,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<InspectFrame>() == 32);
    assert!(core::mem::align_of::<InspectFrame>() == 8);
    assert!(core::mem::offset_of!(InspectFrame, previous) == 0);
    assert!(core::mem::offset_of!(InspectFrame, function) == 8);
    assert!(core::mem::offset_of!(InspectFrame, coroutine) == 16);
    assert!(core::mem::offset_of!(InspectFrame, detail) == 24);
    assert!(core::mem::offset_of!(InspectFrame, site) == 28);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<InspectFrame>() == 20);
    assert!(core::mem::align_of::<InspectFrame>() == 4);
    assert!(core::mem::offset_of!(InspectFrame, previous) == 0);
    assert!(core::mem::offset_of!(InspectFrame, function) == 4);
    assert!(core::mem::offset_of!(InspectFrame, coroutine) == 8);
    assert!(core::mem::offset_of!(InspectFrame, detail) == 12);
    assert!(core::mem::offset_of!(InspectFrame, site) == 16);
};

/// What a compiled function reads of the debugger: whether a statement has to call it, and the innermost record of the thread.
#[repr(C)]
pub struct InspectThread {
    pub gate: core::sync::atomic::AtomicU8,
    pub top: *mut InspectFrame,
}
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(core::mem::size_of::<InspectThread>() == 16);
    assert!(core::mem::align_of::<InspectThread>() == 8);
    assert!(core::mem::offset_of!(InspectThread, gate) == 0);
    assert!(core::mem::offset_of!(InspectThread, top) == 8);
};

#[cfg(target_pointer_width = "32")]
const _: () = {
    assert!(core::mem::size_of::<InspectThread>() == 8);
    assert!(core::mem::align_of::<InspectThread>() == 4);
    assert!(core::mem::offset_of!(InspectThread, gate) == 0);
    assert!(core::mem::offset_of!(InspectThread, top) == 4);
};
// This registry is evaluated by rustc, shared by the build script and layout generator.
// DST size is the allocation prefix; the final offset is the start of the tail.
macro_rules! layout {
    ($name:expr, $ty:ty, $dst:expr, $($field:tt),* $(,)?) => {
        ($name, core::mem::size_of::<$ty>(), core::mem::align_of::<$ty>(),
         &[$((stringify!($field), core::mem::offset_of!($ty, $field))),*], $dst)
    };
}
#[repr(C)]
struct EnumLayout<T> {
    tag: u32,
    payload: T,
}
const PAYLOAD_OFFSET: usize = core::mem::offset_of!(EnumLayout<ExternalBytes>, payload);
/// (name, size or DST prefix size, alignment, field offsets, is DST).
pub type LayoutRows = &'static [(&'static str, usize, usize, &'static [(&'static str, usize)], bool)];
pub const ABI_LAYOUTS: LayoutRows = &[
layout!("Status", Status, false, 0),
layout!("TypeId", TypeId, false, 0),
    layout!("ObjectHeader", ObjectHeader, false, ref_count, type_and_flags),
    layout!("NativeObject", NativeObject, false, header, vtable),
    layout!("NativeVTable", NativeVTable, false, type_id, type_name, type_name_length, size, align, data_offset, flags, trace, drop, call),
layout!("Value", Value, false, 0),
layout!("Immediate", Immediate, false, 0),
layout!("Slot", Slot, false, value, number, boolean, int32, bits),
layout!("SlotKind", SlotKind, false, 0),
layout!("ObjectKind", ObjectKind, false,),
    layout!("SlotObject", SlotObject<[Slot; 0]>, true, header, slots),
    layout!("ClosureObject", ClosureObject<[Slot; 0]>, true, header, code, ext, slots),
    layout!("StringHeader", StringHeader, false, header, length, hash),
    layout!("AsciiString", AsciiString<[u8; 0]>, true, prefix, bytes),
    layout!("Utf16String", Utf16String<[u16; 0]>, true, prefix, units),
    layout!("Utf8String", Utf8String<[u8; 0]>, true, prefix, byte_length, reserved, utf16, bytes),
(
        "StringVariant",
        core::mem::size_of::<StringVariant>(),
        core::mem::align_of::<StringVariant>(),
        &[
            ("tag", 0),
            ("Ascii", PAYLOAD_OFFSET),
            ("Utf16", PAYLOAD_OFFSET),
            ("Utf8", PAYLOAD_OFFSET),
        ],
        false,
    ),
    layout!("ExternalBytes", ExternalBytes, false, data, length, owner, release),
(
        "BytesSource",
        core::mem::size_of::<BytesSource>(),
        core::mem::align_of::<BytesSource>(),
        &[
            ("tag", 0),
            ("Owned.capacity", PAYLOAD_OFFSET),
            ("External", PAYLOAD_OFFSET),
            ("Shared", PAYLOAD_OFFSET),
        ],
        false,
    ),
    layout!("BytesObject", BytesObject, false, header, data, length, source),
    layout!("ArrayObject<Value>", ArrayObject<Value>, false, header, length, capacity, data, storage, ext),
    layout!("ArrayObject<JsFloat>", ArrayObject<JsFloat>, false, header, length, capacity, data, storage, ext),
(
        "ArrayVariant",
        core::mem::size_of::<ArrayVariant>(),
        core::mem::align_of::<ArrayVariant>(),
        &[
            ("tag", 0),
            ("Value", PAYLOAD_OFFSET),
            ("Number", PAYLOAD_OFFSET),
        ],
        false,
    ),
    layout!("TableEntry", TableEntry, false, key, value),
    layout!("TableCursor", TableCursor, false, next, index, generation),
    layout!("TableObject", TableObject, false, header, seed, entries, length, capacity, size, tombstone_count, index, positions, next_position, generation),
    layout!("CapturedValueObject", CapturedValueObject, false, header, value),
    layout!("CapturedScalarObject", CapturedScalarObject, false, header, value),
    layout!("BigIntObject", BigIntObject<[u64; 0]>, true, header, sign, length, limbs),
    layout!("MemberInfo", MemberInfo, false, name, slot, flags, method, accepts, value, getter, setter),
    layout!("MethodInfo", MethodInfo, false, invoke),
    layout!("FunctionInfo", FunctionInfo, false, name, length, flags),
    layout!("TypeInfo", TypeInfo, false, kind, flags, slot_count, slot_kinds, name, preorder, preorder_end, member_count, static_count, members, statics, function, native_name),
    layout!("EntryInfo", EntryInfo, false, name, globals_type),
    layout!("ProgramInfo", ProgramInfo, false, layout_hash, types, type_count, entry_count, entries, platform_symbols),
layout!("PortId", PortId, false, 0),
    layout!("Message", Message, false, port, status, payload),
(
        "Payload",
        core::mem::size_of::<Payload>(),
        core::mem::align_of::<Payload>(),
        &[
            ("tag", 0),
            ("Immediate", PAYLOAD_OFFSET),
            ("Bytes", PAYLOAD_OFFSET),
            ("Detached", PAYLOAD_OFFSET),
        ],
        false,
    ),
layout!("DetachedHandle", DetachedHandle, false, 0),
    layout!("Isolate", Isolate, false, globals, stack_limit, images, heap, _private, _marker),
layout!(
        "IsolateReference",
        IsolateReference,
        false,
        _private,
        _marker
    ),
layout!("Detached", Detached, false, _private, _marker),
layout!("Heap", Heap, false, _private, _marker),
layout!("ObjectPtr", ObjectPtr<ObjectHeader>, false, 0, 1),
layout!("TableIndex", TableIndex, false, 0),
];
#[cfg(target_pointer_width = "64")]
pub const ARM32_LAYOUTS: LayoutRows = &[
layout!("Status", Status, false, 0),
layout!("TypeId", TypeId, false, 0),
    ("ObjectHeader", 8, 4, &[("ref_count", 0), ("type_and_flags", 4)], false),
    ("NativeObject", 12, 4, &[("header", 0), ("vtable", 8)], false),
    ("NativeVTable", 40, 4, &[("type_id", 0), ("type_name", 4), ("type_name_length", 8), ("size", 12), ("align", 16), ("data_offset", 20), ("flags", 24), ("trace", 28), ("drop", 32), ("call", 36)], false),
    ("Value", 4, 4, &[("0", 0)], false),
    ("Immediate", 4, 4, &[("0", 0)], false),
    ("Slot", 4, 4, &[("value", 0), ("number", 0), ("boolean", 0), ("int32", 0), ("bits", 0)], false),
layout!("SlotKind", SlotKind, false, 0),
layout!("ObjectKind", ObjectKind, false,),
    ("SlotObject", 8, 4, &[("header", 0), ("slots", 8)], true),
    ("ClosureObject", 16, 4, &[("header", 0), ("code", 8), ("ext", 12), ("slots", 16)], true),
    ("StringHeader", 16, 4, &[("header", 0), ("length", 8), ("hash", 12)], false),
    ("AsciiString", 16, 4, &[("prefix", 0), ("bytes", 16)], true),
    ("Utf16String", 16, 4, &[("prefix", 0), ("units", 16)], true),
    ("Utf8String", 28, 4, &[("prefix", 0), ("byte_length", 16), ("reserved", 20), ("utf16", 24), ("bytes", 28)], true),
    ("StringVariant", 12, 4, &[("tag", 0), ("Ascii", 4), ("Utf16", 4), ("Utf8", 4)], false),
    ("ExternalBytes", 16, 4, &[("data", 0), ("length", 4), ("owner", 8), ("release", 12)], false),
    ("BytesSource", 20, 4, &[("tag", 0), ("Owned.capacity", 4), ("External", 4), ("Shared", 4)], false),
    ("BytesObject", 36, 4, &[("header", 0), ("data", 8), ("length", 12), ("source", 16)], false),
    ("ArrayObject<Value>", 28, 4, &[("header", 0), ("length", 8), ("capacity", 12), ("data", 16), ("storage", 20), ("ext", 24)], false),
    ("ArrayObject<JsFloat>", 28, 4, &[("header", 0), ("length", 8), ("capacity", 12), ("data", 16), ("storage", 20), ("ext", 24)], false),
    ("ArrayVariant", 8, 4, &[("tag", 0), ("Value", 4), ("Number", 4)], false),
    ("TableEntry", 8, 4, &[("key", 0), ("value", 4)], false),
    ("TableCursor", 16, 8, &[("next", 0), ("index", 8), ("generation", 12)], false),
    ("TableObject", 96, 8, &[("header", 0), ("seed", 8), ("entries", 16), ("length", 20), ("capacity", 24), ("size", 28), ("tombstone_count", 32), ("index", 40), ("positions", 72), ("next_position", 80), ("generation", 88)], false),
    ("CapturedValueObject", 12, 4, &[("header", 0), ("value", 8)], false),
    ("CapturedScalarObject", 12, 4, &[("header", 0), ("value", 8)], false),
    ("BigIntObject", 16, 8, &[("header", 0), ("sign", 8), ("length", 12), ("limbs", 16)], true),
    ("MemberInfo", 32, 4, &[("name", 0), ("slot", 4), ("flags", 8), ("method", 12), ("accepts", 16), ("value", 20), ("getter", 24), ("setter", 28)], false),
    ("MethodInfo", 4, 4, &[("invoke", 0)], false),
    ("FunctionInfo", 12, 4, &[("name", 0), ("length", 4), ("flags", 8)], false),
    ("TypeInfo", 52, 4, &[("kind", 0), ("flags", 4), ("slot_count", 8), ("slot_kinds", 12), ("name", 16), ("preorder", 20), ("preorder_end", 24), ("member_count", 28), ("static_count", 32), ("members", 36), ("statics", 40), ("function", 44), ("native_name", 48)], false),
    ("EntryInfo", 8, 4, &[("name", 0), ("globals_type", 4)], false),
    ("ProgramInfo", 32, 8, &[("layout_hash", 0), ("types", 8), ("type_count", 12), ("entry_count", 16), ("entries", 20), ("platform_symbols", 24)], false),
layout!("PortId", PortId, false, 0),
    ("Message", 32, 8, &[("port", 0), ("status", 8), ("payload", 12)], false),
    ("Payload", 20, 4, &[("tag", 0), ("Immediate", 4), ("Bytes", 4), ("Detached", 4)], false),
    ("DetachedHandle", 4, 4, &[("0", 0)], false),
    ("Isolate", 12, 4, &[("globals", 0), ("stack_limit", 4), ("images", 8), ("heap", 12), ("_private", 12), ("_marker", 12)], false),
layout!(
        "IsolateReference",
        IsolateReference,
        false,
        _private,
        _marker
    ),
layout!("Detached", Detached, false, _private, _marker),
layout!("Heap", Heap, false, _private, _marker),
    ("ObjectPtr", 4, 4, &[("0", 0), ("1", 4)], false),
layout!("TableIndex", TableIndex, false, 0),
];
