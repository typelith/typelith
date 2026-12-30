//! Unsafe reflection boundary. All metadata/pointers passed through the ABI must
//! be live in this program/isolate; no Rust borrow is held across a trampoline.
//! Own properties of the unified Object (deleted static slots, keys in slot 0
//! ext) are object/ext.rs's; reflection reads them through it.
use crate::{
    heap::Heap,
    reflect::{self, Operation},
};
use core::ptr;
use lith_abi::*;

unsafe fn row(program: *const ProgramInfo, id: TypeId) -> Option<&'static TypeInfo> {
    if program.is_null() || id.0 >= (*program).type_count {
        return None;
    }
    (*program).types.add(id.0 as usize).as_ref()
}
unsafe fn type_of(program: *const ProgramInfo, value: Value) -> Option<&'static TypeInfo> {
    if !value.is_heap_ref() {
        return None;
    }
    row(program, (*value.as_ptr::<ObjectHeader>()).type_id())
}
use crate::object::ext::{self, rows as members};
/// Metadata names compare by content without allocating (object/string/mod.rs `equals`).
unsafe fn equal(a: ObjectPtr<StringHeader>, b: ObjectPtr<StringHeader>) -> bool {
    !a.0.is_null() && !b.0.is_null() && crate::object::string::equals(a.0.cast(), b.0.cast())
}
use crate::object::ext::is_text;
unsafe fn builtin_property(
    heap: &Heap,
    ty: Option<&TypeInfo>,
    object: Value,
    name: ObjectPtr<StringHeader>,
) -> Option<Value> {
    if !object.is_heap_ref() {
        return None;
    }
    let length = is_text(name, b"length");
    let header = &*object.as_ptr::<ObjectHeader>();
    if length {
        match header.type_id() {
            TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_UTF8_STRING => {
                return Some(Value::from_f64(
                    (*object.as_ptr::<StringHeader>()).length as f64,
                ))
            }
            TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => {
                return Some(Value::from_f64(
                    (*object.as_ptr::<ArrayObject<Value>>()).length as f64,
                ))
            }
            _ => (),
        }
    }
    let ty = ty?;
    if ty.kind == ObjectKind::Closure {
        let function = ty.function.as_ref()?;
        if length {
            // a bound function carries its own length (object/ext.rs)
            return Some(Value::number(f64::from(ext::bound_length(heap, object).unwrap_or(function.length))));
        }
        if is_text(name, b"name") {
            // a bound function carries its own name too
            if let Some(bound) = ext::bound_name(heap, object) {
                return Some(bound);
            }
            return Some(if function.name.0.is_null() {
                VAL_UNDEFINED
            } else {
                function.name.value()
            });
        }
    }
    None
}
/// `constructor` of a class instance or of a class value: inherited, so it has no member row. Dictionaries and object literals
/// have no prototype.
unsafe fn inherits_constructor(ty: &TypeInfo, name: ObjectPtr<StringHeader>) -> bool {
    ty.flags & TYPE_FLAG_ANONYMOUS == 0 && is_text(name, b"constructor")
}
// One pass, independent of row order. A field can be both the property and its
// write trampoline. Accessors and methods have separate operation rows. Has
// only observes their presence and never calls a reader.
#[derive(Default)]
struct Resolution<'a> {
    property: Option<&'a MemberInfo>,
    operation: Option<&'a MemberInfo>,
}

unsafe fn resolve(ty: &TypeInfo, name: ObjectPtr<StringHeader>, op: Option<Operation>) -> Resolution<'_> {
    let mut result = Resolution::default();
    let mut setter_only = None;
    for m in members(ty) {
        if !equal(m.name, name) { continue; }
        if ext::property(ty, m) && result.property.is_none() {
            result.property = Some(m);
        }
        if m.flags & MEMBER_REFLECT == 0 { continue; }
        match op {
            None if m.flags & (MEMBER_METHOD | MEMBER_GETTER | MEMBER_SETTER) != 0 => {
                result.operation = Some(m);
                break;
            }
            Some(Operation::Get) if m.flags & MEMBER_GETTER != 0 => {
                result.operation = Some(m);
                break;
            }
            Some(kind) if reflect::accepts(m, kind) => {
                result.operation.get_or_insert(m);
            }
            Some(Operation::Get) => setter_only = Some(m),
            _ => (),
        }
    }
    // A reflected set-only accessor reads undefined, even with no getter trampoline.
    result.operation = result.operation.or(setter_only);
    result
}
/// A static slot of `object` (ext.rs's reader, the one copy), None past the row's slots.
unsafe fn read(object: Value, ty: &TypeInfo, slot: u32) -> Option<Value> {
    (slot < ty.slot_count && !ty.slot_kinds.is_null()).then(|| crate::object::ext::read(ty, object.as_ptr::<ObjectHeader>(), slot))
}
unsafe fn invoke(
    iso: *mut lith_abi::Isolate,
    object: Value,
    member: &MemberInfo,
    args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status {
    if !super::is_current(iso) { return STATUS_INVALID_ARGUMENT; }
    let callback = (*member.method).invoke;
    callback(iso, object, args, argc, out)
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_class_name(iso: *mut Isolate, value: Value) -> ObjectPtr<StringHeader> {
    let Some(iso) = iso.cast::<super::Isolate>().as_mut() else { return ObjectPtr::null() };
    if value.is_heap_ref() && (*value.as_ptr::<ObjectHeader>()).type_id() == TYPE_OPAQUE {
        return crate::object::native::opaque_type_name(&mut iso.heap, value);
    }
    type_of(iso.heap.program(), value)
        .filter(|t| reflect::visible(t))
        .map_or(ObjectPtr::null(), |t| t.name)
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_opaque_class_name(iso: *mut Isolate, value: Value) -> Value {
    if value.is_heap_ref() && (*value.as_ptr::<ObjectHeader>()).type_id() == TYPE_OPAQUE {
        let name = lithrt_reflect_class_name(iso, value);
        if !name.0.is_null() {
            return name.value();
        }
    }
    VAL_NULL
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_function_name(
    iso: *mut Isolate,
    closure: ObjectPtr<ClosureObject>,
) -> ObjectPtr<StringHeader> {
    let Some(state) = iso.cast::<super::Isolate>().as_ref() else { return ObjectPtr::null() };
    let Some(f) = type_of(state.heap.program(), closure.value())
        .filter(|t| t.kind == ObjectKind::Closure)
        .and_then(|t| t.function.as_ref())
    else {
        return ObjectPtr::null();
    };
    match ext::bound_name(&state.heap, closure.value()) {
        Some(bound) => ObjectPtr::from_header(bound.as_ptr()),
        None => f.name,
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_function_length(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>) -> u32 {
    let Some(state) = iso.cast::<super::Isolate>().as_ref() else { return 0 };
    let Some(f) = type_of(state.heap.program(), closure.value())
        .filter(|t| t.kind == ObjectKind::Closure)
        .and_then(|t| t.function.as_ref())
    else {
        return 0;
    };
    ext::bound_length(&state.heap, closure.value()).unwrap_or(f.length)
}
/// For a class of the program as a value, the name of the class that it extends, or null; undefined for everything else.
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_class_base(iso: *mut Isolate, value: Value) -> Value {
    let Some(state) = iso.cast::<super::Isolate>().as_ref() else { return VAL_UNDEFINED };
    match type_of(state.heap.program(), value).filter(|t| crate::object::ext::is_class(t)) {
        Some(class) if class.name.0.is_null() => VAL_NULL,
        Some(class) => class.name.value(),
        None => VAL_UNDEFINED,
    }
}
/// `Function.prototype.bind` sets the bound closure's own `length` (`key` is the string `length`, `value` a number) or `name`
/// (`key` `name`, `value` a string); false when `closure` cannot hold it (object/ext.rs `set_bound`).
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_function_set_bound(
    iso: *mut lith_abi::Isolate,
    closure: ObjectPtr<ClosureObject>,
    key: ObjectPtr<StringHeader>,
    value: Value,
) -> bool {
    if iso.is_null() || !super::is_current(iso) {
        return false;
    }
    ext::set_bound(&mut (*iso.cast::<super::Isolate>()).heap, closure.value(), key, value)
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_get(
    iso: *mut lith_abi::Isolate,
    object: Value,
    name: ObjectPtr<StringHeader>,
    out: *mut Value,
) -> Status {
    if !super::is_current(iso) || out.is_null() {
        return STATUS_INVALID_ARGUMENT;
    }
    let heap = &(*iso.cast::<super::Isolate>()).heap;
    let ty = type_of(heap.program(), object);
    if let Some(value) = builtin_property(heap, ty, object, name) {
        out.write(value);
        return STATUS_OK;
    }
    if object.is_heap_ref()
        && (TYPE_ASCII_STRING.0..=TYPE_NUMBER_ARRAY.0)
            .contains(&(*object.as_ptr::<ObjectHeader>()).type_id().0)
    {
        out.write(VAL_UNDEFINED);
        return STATUS_OK;
    }
    let Some(ty) = ty.filter(|t| reflect::visible(t) || t.kind == ObjectKind::Native) else {
        return STATUS_INVALID_ARGUMENT;
    };
    let hit = resolve(ty, name, Some(Operation::Get));
    // Native data fields used to enter through the TS own-property probe.
    // Their offset readers are own rows, never prototype methods.
    if ty.kind == ObjectKind::Native && !hit.property.is_some_and(ext::own) {
        return STATUS_INVALID_ARGUMENT;
    }
    if let Some(m) = hit.operation.or(hit.property) {
        if m.flags & MEMBER_GETTER != 0 && reflect::invocable(m, Operation::Get) {
            return invoke(iso, object, m, ptr::null(), 0, out);
        }
        // a computed-key read of a method or accessor, or of a class value's static, needs `@reflect` (its trampoline
        // row); an instance's data fields read without it
        if m.flags & MEMBER_REFLECT == 0 && (m.flags & (MEMBER_METHOD | MEMBER_GETTER | MEMBER_SETTER) != 0 || ty.kind == ObjectKind::Closure) {
            return STATUS_INVALID_ARGUMENT;
        }
    }
    // the member rows (S1: data slots, static fields, method values, getters) and the ext table, object/ext.rs
    let value = ext::get_resolved(iso, heap, object, ty, name, hit.property);
    // `constructor`: an inherited member that no row describes, so undefined would be a wrong answer.
    if value == VAL_UNDEFINED && inherits_constructor(ty, name) && !ext::has_resolved(heap, object.as_ptr::<ObjectHeader>(), ty, name, hit.property) {
        return STATUS_INVALID_ARGUMENT;
    }
    if value == VAL_EXCEPTION {
        // a getter threw: the exception is pending on the isolate
        out.write((*iso.cast::<super::Isolate>()).exception());
        return STATUS_EXCEPTION;
    }
    out.write(value);
    STATUS_OK
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_set(
    iso: *mut lith_abi::Isolate,
    object: Value,
    name: ObjectPtr<StringHeader>,
    value: Value,
    out: *mut bool,
) -> Status {
    if !super::is_current(iso) || out.is_null() || !object.is_heap_ref() {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(ty) = type_of((*iso.cast::<super::Isolate>()).heap.program(), object)
        .filter(|t| reflect::visible(t))
    else {
        return STATUS_INVALID_ARGUMENT;
    };
    let hit = resolve(ty, name, Some(Operation::Set));
    let p = object.as_ptr::<ObjectHeader>();
    // A refusal is an ordinary false result. A missing permission and
    // trampoline type failures remain errors. Frozen objects may run setters.
    if ext::read_only(p, hit.property) {
        out.write(false);
        return STATUS_OK;
    }
    if ty.kind != ObjectKind::Closure && (*p).flags() & HF_STATIC != 0 {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(m) = hit.operation.filter(|m| reflect::invocable(m, Operation::Set)) else {
        return STATUS_INVALID_ARGUMENT;
    };
    let mut result = VAL_UNDEFINED;
    let status = invoke(iso, object, m, &value, 1, &mut result);
    if status == STATUS_OK {
        out.write(true);
    } else if status == STATUS_EXCEPTION {
        (*iso.cast::<super::Isolate>()).set_exception(result);
    }
    status
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_call(
    iso: *mut lith_abi::Isolate,
    object: Value,
    name: ObjectPtr<StringHeader>,
    args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status {
    if !super::is_current(iso) || out.is_null() || (argc != 0 && args.is_null()) {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(ty) = type_of((*iso.cast::<super::Isolate>()).heap.program(), object)
        .filter(|t| reflect::visible(t))
    else {
        return STATUS_INVALID_ARGUMENT;
    };
    let Some(m) =
        resolve(ty, name, Some(Operation::Call)).operation.filter(|m| reflect::invocable(m, Operation::Call))
    else {
        return STATUS_INVALID_ARGUMENT;
    };
    invoke(iso, object, m, args, argc, out)
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_has(iso: *mut Isolate, object: Value, name: ObjectPtr<StringHeader>) -> bool {
    let Some(state) = iso.cast::<super::Isolate>().as_ref() else { return false };
    let heap = &state.heap;
    let ty = type_of(heap.program(), object);
    if builtin_property(heap, ty, object, name).is_some() {
        return true;
    }
    let Some(ty) = ty else { return false };
    if !reflect::visible(ty) && ty.kind != ObjectKind::Native { return false; }
    if inherits_constructor(ty, name) { return true; }
    let hit = resolve(ty, name, None);
    if ty.kind == ObjectKind::Native {
        return hit.property.is_some_and(ext::own);
    }
    hit.operation.is_some() || ext::has_resolved(heap, object.as_ptr::<ObjectHeader>(), ty, name, hit.property)
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_reflect_global(
    iso: *mut lith_abi::Isolate,
    name: ObjectPtr<StringHeader>,
) -> Value {
    let Some(state) = iso.cast::<super::Isolate>().as_ref() else {
        return VAL_UNDEFINED;
    };
    let object = state.globals.value();
    let Some(ty) = type_of(state.heap.program(), object) else {
        return VAL_UNDEFINED;
    };
    let Some(m) = members(ty).iter().find(|m| {
        m.flags & (MEMBER_STDLIB_GLOBAL | MEMBER_REFLECT) == (MEMBER_STDLIB_GLOBAL | MEMBER_REFLECT)
            && equal(m.name, name)
    }) else {
        return VAL_UNDEFINED;
    };
    if m.flags & MEMBER_GETTER != 0 && reflect::invocable(m, Operation::Get) {
        let mut out = VAL_UNDEFINED;
        return if invoke(iso, object, m, ptr::null(), 0, &mut out) == STATUS_OK { out } else { VAL_UNDEFINED };
    }
    read(object, ty, m.slot).unwrap_or(VAL_UNDEFINED)
}
const _: LithrtReflectGetFn = lithrt_reflect_get;
const _: LithrtReflectSetFn = lithrt_reflect_set;
const _: LithrtReflectCallFn = lithrt_reflect_call;
const _: LithrtReflectHasFn = lithrt_reflect_has;
const _: LithrtReflectGlobalFn = lithrt_reflect_global;
const _: LithrtReflectClassNameFn = lithrt_reflect_class_name;
const _: LithrtOpaqueClassNameFn = lithrt_opaque_class_name;
const _: LithrtReflectFunctionNameFn = lithrt_reflect_function_name;
const _: LithrtReflectFunctionLengthFn = lithrt_reflect_function_length;
const _: LithrtReflectClassBaseFn = lithrt_reflect_class_base;
const _: LithrtReflectFunctionSetBoundFn = lithrt_reflect_function_set_bound;

#[cfg(test)]
mod tests;

#[test]
fn regression_unentered_isolate_rejects_get() {
    unsafe {
        let program = crate::test_support::Program::new();
        let mut iso = super::Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut super::Isolate).cast();
        let mut out = VAL_UNDEFINED;
        let text = crate::object::string::from_utf8(&mut iso.heap, b"x", crate::gc::count::Birth::Normal);
        let name = ObjectPtr::from_header(text.cast());
        assert_eq!(lithrt_reflect_get(raw, name.value(), name, &mut out), STATUS_INVALID_ARGUMENT);
    }
}
