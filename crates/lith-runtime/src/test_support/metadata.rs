use core::ptr;
use lith_abi::*;

#[repr(C, align(8))]
pub(crate) struct StaticAscii<const N: usize> {
    prefix: StringHeader,
    bytes: [u8; N],
}
impl<const N: usize> StaticAscii<N> {
    pub(crate) const fn new(bytes: [u8; N]) -> Self {
        Self {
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
    pub(crate) const fn ptr(&self) -> ObjectPtr<StringHeader> {
        ObjectPtr::from_header(ptr::addr_of!(self.prefix.header).cast_mut())
    }
}

pub(crate) const fn blank_type() -> TypeInfo {
    TypeInfo {
        kind: ObjectKind::Builtin,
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

pub(crate) const fn data_member(name: ObjectPtr<StringHeader>, slot_idx: u32) -> MemberInfo {
    MemberInfo {
        name,
        slot: slot_idx,
        flags: 0,
        method: ptr::null(),
        accepts: None,
        value: VAL_UNDEFINED,
        getter: None,
        setter: None,
    }
}

/// The caller owns both tables and must keep them alive while the program is in use.
pub(crate) const fn program_info(types: &[TypeInfo], entries: &[EntryInfo]) -> ProgramInfo {
    ProgramInfo {
        layout_hash: LAYOUT_HASH,
        types: types.as_ptr(),
        type_count: types.len() as u32,
        entry_count: entries.len() as u32,
        entries: if entries.is_empty() { ptr::null() } else { entries.as_ptr() },
        platform_symbols: ptr::null(),
    }
}
