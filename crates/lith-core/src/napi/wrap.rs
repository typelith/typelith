//! Node-API Group 7: `napi_wrap`, type tags, finalizers and references.
//!
//! A reference with a positive count holds exactly one count on its value (taken at 0 → 1, given back at 1 → 0; the
//! `pin` contract). At count 0 it holds a native weak record (no finalizer) instead: once the object
//! is freed the record reads as a hole, `napi_get_reference_value` answers NULL, and `napi_reference_ref` never
//! revives it.
use super::{
    env::{arg, put, Res, E},
    rt,
    state::Finalizer,
    types::*,
};
use lith_abi as abi;

struct Ref {
    count: u32,
    /// The value while `count > 0` (one count), else hole.
    value: abi::Value,
    /// The weak record while `count == 0`, else 0.
    weak: u64,
    dead: bool,
}

unsafe fn new_ref(e: E, value: abi::Value, count: u32) -> Res<napi_ref> {
    // Node-API 10: a module that declares it may reference any value; without a weak form it is gone at count 0.
    let weakable = abi::lithrt_weak_is_key(e.iso(), value);
    if !weakable && e.s().api_version < 10 {
        return e.fail(napi_invalid_arg, "only objects, functions and externals can be referenced");
    }
    let mut r = Ref { count, value: abi::VAL_HOLE, weak: 0, dead: false };
    if count > 0 {
        abi::lithrt_gc_retain(value);
        r.value = value;
    } else if weakable {
        r.weak = abi::lithrt_weak_native_add(e.iso(), value, 0, false);
        if r.weak == 0 {
            return Err(napi_generic_failure);
        }
    } else {
        r.dead = true;
    }
    let r = Box::into_raw(Box::new(r));
    e.s().refs.insert(r as usize);
    Ok(r.cast())
}
fn ref_of(e: E, r: napi_ref) -> Res<&'static mut Ref> {
    if r.is_null() || !e.s().refs.contains(&(r as usize)) {
        return Err(napi_invalid_arg);
    }
    // SAFETY: a live Box<Ref> of this environment.
    Ok(unsafe { &mut *r.cast::<Ref>() })
}
unsafe fn free_ref(e: E, r: *mut Ref) {
    let r = Box::from_raw(r);
    if r.value != abi::VAL_HOLE {
        abi::lithrt_gc_release(e.iso(), r.value);
    }
    if r.weak != 0 {
        abi::lithrt_weak_native_remove(e.iso(), r.weak);
    }
}
/// The referenced value, `None` once it is gone.
unsafe fn target(e: E, r: &mut Ref) -> Option<abi::Value> {
    if r.dead {
        return None;
    }
    if r.value != abi::VAL_HOLE {
        return Some(r.value);
    }
    let value = abi::lithrt_weak_native_get(e.iso(), r.weak);
    if value == abi::VAL_HOLE {
        r.dead = true;
        return None;
    }
    Some(value)
}

/// Exit step 6: every reference the addon did not delete.
pub(super) unsafe fn release_all(e: E) {
    for r in std::mem::take(&mut e.s().refs) {
        free_ref(e, r as *mut Ref);
    }
}

fn object_arg(e: E, object: napi_value) -> Res<abi::Value> {
    let value = e.value(object)?;
    if !rt::is_object(value) {
        return Err(napi_object_expected);
    }
    Ok(value)
}

napi! {
    fn napi_wrap(env, js_object: napi_value, native_object: *mut c_void, finalize_cb: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_ref) {
        let object = object_arg(env, js_object)?;
        let meta = env.state().meta_or_insert(object).ok_or(napi_object_expected)?;
        if meta.wrap.is_some() {
            return Err(napi_invalid_arg);
        }
        let meta_ptr: *mut super::state::Meta = meta;
        let r = if result.is_null() { std::ptr::null_mut() } else { new_ref(env, object, 0)? };
        (*meta_ptr).wrap = Some(Finalizer { env, cb: finalize_cb, data: native_object, hint: finalize_hint });
        if !result.is_null() {
            result.write(r);
        }
        Ok(())
    }
    fn napi_unwrap(env, js_object: napi_value, result: *mut *mut c_void) {
        let object = object_arg(env, js_object)?;
        let wrap = env.state().meta(object).and_then(|m| m.wrap.as_ref()).ok_or(napi_invalid_arg)?;
        put(result, wrap.data)
    }
    /// The finalizer is not called (Node-API).
    fn napi_remove_wrap(env, js_object: napi_value, result: *mut *mut c_void) {
        let object = object_arg(env, js_object)?;
        let wrap = env.state().meta(object).and_then(|m| m.wrap.take()).ok_or(napi_invalid_arg)?;
        if !result.is_null() {
            result.write(wrap.data);
        }
        Ok(())
    }
    fn napi_type_tag_object(env, value: napi_value, type_tag: *const napi_type_tag) {
        env.preamble()?;
        arg(type_tag)?;
        let object = object_arg(env, value)?;
        let meta = env.state().meta_or_insert(object).ok_or(napi_object_expected)?;
        if meta.tag.is_some() {
            return Err(napi_invalid_arg);
        }
        meta.tag = Some(*type_tag);
        Ok(())
    }
    fn napi_check_object_type_tag(env, value: napi_value, type_tag: *const napi_type_tag, result: *mut bool) {
        env.preamble()?;
        arg(type_tag)?;
        arg(result)?;
        let object = object_arg(env, value)?;
        put(result, env.state().meta(object).and_then(|m| m.tag).is_some_and(|tag| tag == *type_tag))
    }
    fn napi_add_finalizer(env, js_object: napi_value, finalize_data: *mut c_void, finalize_cb: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_ref) {
        if finalize_cb.is_none() {
            return Err(napi_invalid_arg);
        }
        let object = object_arg(env, js_object)?;
        let r = if result.is_null() { std::ptr::null_mut() } else { new_ref(env, object, 0)? };
        if env.state()
            .add_finalizer(object, Finalizer { env, cb: finalize_cb, data: finalize_data, hint: finalize_hint })
            .is_none()
        {
            if !r.is_null() {
                env.s().refs.remove(&(r as usize));
                free_ref(env, r.cast());
            }
            return Err(napi_generic_failure);
        }
        if !result.is_null() {
            result.write(r);
        }
        Ok(())
    }
    fn napi_create_reference(env, value: napi_value, initial_refcount: u32, result: *mut napi_ref) {
        arg(result)?;
        let value = env.value(value)?;
        put(result, new_ref(env, value, initial_refcount)?)
    }
    fn napi_delete_reference(env, r: napi_ref) {
        ref_of(env, r)?;
        env.s().refs.remove(&(r as usize));
        free_ref(env, r.cast());
        Ok(())
    }
    fn napi_reference_ref(env, r: napi_ref, result: *mut u32) {
        let entry = ref_of(env, r)?;
        if entry.count == 0 {
            if let Some(value) = target(env, entry) {
                abi::lithrt_gc_retain(value);
                entry.value = value;
                abi::lithrt_weak_native_remove(env.iso(), entry.weak);
                entry.weak = 0;
            }
        }
        entry.count += 1;
        if !result.is_null() {
            result.write(entry.count);
        }
        Ok(())
    }
    fn napi_reference_unref(env, r: napi_ref, result: *mut u32) {
        let entry = ref_of(env, r)?;
        if entry.count == 0 {
            return Err(napi_generic_failure);
        }
        entry.count -= 1;
        if entry.count == 0 && entry.value != abi::VAL_HOLE {
            let value = std::mem::replace(&mut entry.value, abi::VAL_HOLE);
            if abi::lithrt_weak_is_key(env.iso(), value) {
                entry.weak = abi::lithrt_weak_native_add(env.iso(), value, 0, false);
            }
            abi::lithrt_gc_release(env.iso(), value);
            if entry.weak == 0 {
                entry.dead = true;
            }
        }
        if !result.is_null() {
            result.write(entry.count);
        }
        Ok(())
    }
    fn napi_get_reference_value(env, r: napi_ref, result: *mut napi_value) {
        arg(result)?;
        let entry = ref_of(env, r)?;
        put(result, target(env, entry).map_or(std::ptr::null_mut(), |v| env.push(v)))
    }
}
