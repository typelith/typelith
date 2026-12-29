use std::{boxed::Box, vec::Vec};
use lith_abi::*;

pub(crate) mod metadata;

pub struct Program {
    pub info: Box<ProgramInfo>,
    pub(crate) _types: Vec<TypeInfo>,
    _entries: Box<[EntryInfo]>,
    _kinds: Box<[SlotKind]>,
}
impl Program {
    pub fn with_object_fields() -> Self {
        let mut program = Self::new();
        let ty = &mut program._types[22];
        ty.slot_count = 3;
        static KINDS: [SlotKind; 3] = [SlotKind::Value, SlotKind::Value, SlotKind::Float64];
        ty.slot_kinds = KINDS.as_ptr();
        program
    }

    pub fn new() -> Self {
        let kinds: Box<[SlotKind]> = Box::new([SlotKind::Value, SlotKind::Float64]);
        let types = (0..23)
            .map(|i| TypeInfo {
                kind: if i == 21 {
                    ObjectKind::Globals
                } else if i == 22 {
                    ObjectKind::Object
                } else {
                    ObjectKind::Builtin
                },
                slot_count: if i >= 21 { 2 } else { 0 },
                slot_kinds: kinds.as_ptr(),
                ..metadata::blank_type()
            })
            .collect::<Vec<_>>();
        let entries: Box<[EntryInfo]> = Box::new([EntryInfo {
            name: ObjectPtr::null(),
            globals_type: TypeId(21),
        }]);
        let info = Box::new(metadata::program_info(&types, &entries));
        Self {
            info,
            _types: types,
            _entries: entries,
            _kinds: kinds,
        }
    }
}
