//! Compiled-program metadata for empty entries, a captureless closure and byte round trips.
use lith_abi::*;
use core::ptr;
#[repr(transparent)]
struct Metadata<T>(T);
unsafe impl<T> Sync for Metadata<T> {}
const fn ty() -> TypeInfo {
    TypeInfo {
        kind: ObjectKind::Globals,
        flags: 0,
        slot_count: 0,
        slot_kinds: ptr::null(),
        name: ObjectPtr::null(),
        preorder: 0,
        preorder_end: 0,
        member_count: 0,
        static_count: 0,
        members: ptr::null(),
        statics: ptr::null(),
        function: ptr::null(),
        native_name: ObjectPtr::null(),
    }
}
static SLOT_KINDS: [SlotKind; 1] = [SlotKind::None];
// Vec<u8> arguments and results cross a live isolate as a real std Uint8Array.
const fn name<const N: usize>(bytes: [u8; N]) -> AsciiString<[u8; N]> {
    AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC | HF_READ_ONLY,
            },
            length: N as u32,
            hash: 0,
        },
        bytes,
    }
}
static BUFFER_STATE: AsciiString<[u8; 11]> = name(*b"BufferState");
static BUFFER: AsciiString<[u8; 11]> = name(*b"ArrayBuffer");
static VIEW_STATE: AsciiString<[u8; 15]> = name(*b"TypedArrayState");
static VIEW: AsciiString<[u8; 10]> = name(*b"Uint8Array");

const fn object<const N: usize>(name: &'static AsciiString<[u8; N]>, brand: u32, slots: &'static [SlotKind]) -> TypeInfo {
    TypeInfo {
        kind: ObjectKind::Object,
        name: ObjectPtr::from_header(ptr::addr_of!(name.prefix.header).cast_mut()),
        flags: brand << TYPE_STD_BRAND_SHIFT,
        slot_count: slots.len() as u32,
        slot_kinds: slots.as_ptr(),
        ..ty()
    }
}
static TYPES: Metadata<[TypeInfo; 27]> = Metadata({
    use SlotKind as K;
    let mut types = [const { ty() }; 27];
    types[22].kind = ObjectKind::Closure;
    types[22].slot_count = 1;
    types[22].slot_kinds = SLOT_KINDS.as_ptr();
    types[23] = object(&BUFFER_STATE, STD_BRAND_STD_STATE, &[K::Value, K::Value]);
    types[24] = object(&BUFFER, STD_BRAND_ARRAY_BUFFER, &[K::Value, K::Value]);
    types[25] = object(&VIEW_STATE, STD_BRAND_STD_STATE, &[K::Value, K::Value, K::Value, K::Float64, K::Float64, K::Float64]);
    types[26] = object(&VIEW, STD_BRAND_TYPED_ARRAY, &[K::Value, K::Value, K::Value, K::Int32, K::Int32]);
    types
});
static ENTRIES: Metadata<[EntryInfo; 2]> = Metadata([
    EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    },
    EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    },
]);
#[export_name = "lithprog_info"]
static INFO: Metadata<ProgramInfo> = Metadata(ProgramInfo {
    layout_hash: LAYOUT_HASH,
    types: TYPES.0.as_ptr(),
    type_count: TYPES.0.len() as u32,
    entry_count: 2,
    entries: ENTRIES.0.as_ptr(),
    platform_symbols: core::ptr::null(),
});


#[no_mangle]
unsafe extern "C" fn lithprog_init(_: *mut Isolate, _: u32) -> Status { STATUS_OK }
#[no_mangle]
unsafe extern "C" fn lithprog_checkpoint(_: *mut Isolate) -> Status { STATUS_OK }
#[no_mangle]
unsafe extern "C" fn lithprog_report(_: *mut Isolate, _: Value) {}
// No Intl data. MSVC wants every symbol an object refers to, also one the linker drops afterwards.
#[no_mangle]
static lith_intl_data: u8 = 0;
#[no_mangle]
static lith_intl_data_len: u64 = 0;
extern "C" {
    /// embed_host.c: a C host of the program. `observe` runs in its on_ready; the result is lith_main's.
    pub fn embed_host(
        observe: unsafe extern "C" fn(*mut core::ffi::c_void, *mut IsolateReference, *mut IsolateReference),
        ctx: *mut core::ffi::c_void,
    ) -> i32;
}
