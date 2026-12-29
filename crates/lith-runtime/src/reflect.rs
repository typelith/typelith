//! Reflection policy. Raw metadata/object access and C calls live in isolate::reflection.
#![forbid(unsafe_code)]
use lith_abi::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Operation {
    Get,
    Set,
    Call,
}

pub(crate) fn visible(ty: &TypeInfo) -> bool {
    matches!(
        ty.kind,
        ObjectKind::Object | ObjectKind::Closure
    )
}
/// Whether a member row can serve `op`. A `@reflect` row is one operation (its own trampoline), so the flag decides. A property
/// row of S1 (no MEMBER_REFLECT) is one per name and may carry getter and setter together (an accessor pair, an `accessor`
/// field): it matches every operation, so that `invocable` can refuse it and the permission guard in `lithrt_reflect_get` sees it.
pub(crate) fn accepts(member: &MemberInfo, op: Operation) -> bool {
    if member.flags & MEMBER_REFLECT == 0 {
        return true;
    }
    match op {
        // Property rows combine both accessor bits. Only a setter-only row lacks a read.
        Operation::Get => member.flags & (MEMBER_GETTER | MEMBER_SETTER) != MEMBER_SETTER,
        Operation::Set => member.flags & (MEMBER_METHOD | MEMBER_GETTER) == 0,
        Operation::Call => member.flags & MEMBER_METHOD != 0,
    }
}
pub(crate) fn invocable(member: &MemberInfo, op: Operation) -> bool {
    member.flags & MEMBER_REFLECT != 0
        && !member.method.is_null()
        && !(op == Operation::Set && member.flags & MEMBER_READONLY != 0)
}
