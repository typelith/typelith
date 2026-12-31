//! Node-API Group 3: objects, arrays, dates and properties.
//!
//! Plain Node-API objects are bare TYPE_RECORD objects (string keys; numeric keys by their canonical spelling, and the
//! runtime has no Symbol values). What a record cannot hold lives in the object's side-table entry (state.rs `Meta`):
//! the emulated [[Prototype]] that `napi_define_class` instances read methods and accessors through, accessor
//! properties, property attributes and the sealed flag. The emulation is what Node-API calls see; compiled code reads
//! the object's own properties.
use super::{
    env::{arg, put, Res, E},
    rt,
    state::Accessor,
    types::*,
};
use lith_abi as abi;

unsafe fn array_get(e: E, array: abi::Value, index: u32) -> abi::Value {
    let mut out = abi::VAL_UNDEFINED;
    if abi::lithrt_array_get_value(e.heap(), rt::ptr(array), index, &mut out) != abi::STATUS_OK || out == abi::VAL_HOLE {
        return abi::VAL_UNDEFINED;
    }
    out
}
unsafe fn array_len(e: E, array: abi::Value) -> u32 {
    abi::lithrt_array_length(e.heap(), rt::ptr(array))
}
unsafe fn array_set(e: E, array: abi::Value, index: u32, value: abi::Value) -> Res {
    if abi::lithrt_array_set_value(e.heap(), rt::ptr(array), index, value) != abi::STATUS_OK {
        return e.fail(napi_generic_failure, "cannot store the array element");
    }
    Ok(())
}

/// An own property as Node-API calls see it.
enum Own {
    Accessor { getter: abi::Value, setter: abi::Value, attributes: napi_property_attributes },
    Data(napi_property_attributes),
}
impl Own {
    fn attributes(&self) -> napi_property_attributes {
        match self {
            Own::Accessor { attributes, .. } | Own::Data(attributes) => *attributes,
        }
    }
}
unsafe fn attribute_mask(e: E, object: abi::Value, sealed: bool) -> napi_property_attributes {
    if abi::lithrt_object_is_frozen(e.heap(), object) {
        napi_enumerable
    } else if sealed {
        !napi_configurable
    } else {
        ALL_ATTRIBUTES
    }
}
/// `string` is the key's string, made on first use.
unsafe fn own(e: E, object: abi::Value, key: &rt::Key, string: &mut Option<abi::Value>) -> Res<Option<Own>> {
    let meta = e.state().meta(object);
    let kept = attribute_mask(e, object, meta.as_ref().is_some_and(|m| m.sealed));
    if let Some(a) = meta.as_ref().and_then(|m| m.accessor(key)) {
        return Ok(Some(Own::Accessor { getter: a.getter, setter: a.setter, attributes: a.attributes & kept }));
    }
    let mut attributes = ALL_ATTRIBUTES;
    let index = if rt::is_array(object) { key.index() } else { None };
    let present = if let Some(index) = index {
        index < array_len(e, object)
    } else if rt::is_array(object) && *key == "length".into() {
        attributes = napi_writable;
        true
    } else {
        let k = match *string {
            Some(k) => k,
            None => *string.insert(key.string(e)?),
        };
        abi::lithrt_object_has_property(e.heap(), object, rt::ptr(k))
    };
    if !present {
        return Ok(None);
    }
    if let Some(a) = meta.as_ref().and_then(|m| m.attributes.get(key)) {
        attributes = *a;
    }
    Ok(Some(Own::Data(attributes & kept)))
}
/// The property `key` of `object` or of the nearest emulated prototype that has it, and its holder.
unsafe fn find(e: E, object: abi::Value, key: &rt::Key, string: &mut Option<abi::Value>) -> Res<Option<(abi::Value, Own)>> {
    let mut current = object;
    loop {
        if let Some(found) = own(e, current, key, string)? {
            return Ok(Some((current, found)));
        }
        match e.state().meta(current) {
            Some(meta) if meta.proto != abi::VAL_HOLE => current = meta.proto,
            _ => return Ok(None),
        }
    }
}
/// The value of an own data property.
unsafe fn load(e: E, object: abi::Value, key: &rt::Key, string: Option<abi::Value>) -> Res<abi::Value> {
    if rt::is_array(object) {
        if let Some(index) = key.index() {
            return Ok(array_get(e, object, index));
        }
        if *key == "length".into() {
            return Ok(abi::Value::number(array_len(e, object) as f64));
        }
    }
    let value = abi::lithrt_object_get_property(e.iso(), object, rt::ptr(string.ok_or(napi_generic_failure)?));
    if value == abi::VAL_EXCEPTION {
        return Err(e.catch());
    }
    Ok(value)
}
/// A rejected write is silent for assignment, but fails a property definition.
unsafe fn store(e: E, object: abi::Value, key: &rt::Key, value: abi::Value) -> Res<bool> {
    if rt::is_array(object) {
        let length = array_len(e, object);
        if let Some(index) = key.index() {
            if index >= length {
                let descriptor = own(e, object, &"length".into(), &mut None)?;
                if !descriptor.is_some_and(|d| d.attributes() & napi_writable != 0) {
                    return Ok(false);
                }
                if abi::lithrt_array_set_length(e.heap(), rt::ptr(object), index + 1) != abi::STATUS_OK {
                    return e.fail(napi_generic_failure, "cannot grow the array");
                }
            }
            array_set(e, object, index, value)?;
            return Ok(true);
        }
        if *key == "length".into() {
            let n = if value.is_number() { value.as_number() } else { -1.0 };
            if n < 0.0 || n.fract() != 0.0 || n > u32::MAX as f64 {
                return super::error::throw_new(e, "RangeError", "Invalid array length").map(|()| false);
            }
            let requested = n as u32;
            let mut end = requested;
            // ArraySetLength deletes from the end down to the first nonconfigurable index.
            let meta = e.state().meta(object);
            if let Some(m) = meta.as_ref().filter(|_| requested < length) {
                if m.sealed {
                    return Ok(false); // all dense elements are nonconfigurable
                }
                let data = m.attributes.iter().map(|(k, a)| (k, *a));
                let accessors = m.accessors.iter().map(|a| (&a.key, a.attributes));
                for (k, _) in data.chain(accessors).filter(|(_, a)| a & napi_configurable == 0) {
                    if let Some(index) = k.index() {
                        end = end.max(index + 1);
                    }
                }
            }
            if abi::lithrt_array_set_length(e.heap(), rt::ptr(object), end) != abi::STATUS_OK {
                return Err(napi_generic_failure);
            }
            if let Some(m) = meta.filter(|_| end < length) {
                m.attributes.retain(|k, _| k.index().is_none_or(|i| i < end));
                m.accessors.retain(|a| {
                    if a.key.index().is_none_or(|i| i < end) {
                        return true;
                    }
                    abi::lithrt_gc_release(e.iso(), a.getter);
                    abi::lithrt_gc_release(e.iso(), a.setter);
                    false
                });
            }
            return Ok(end == requested);
        }
    }
    let mut written = false;
    e.check(abi::lithrt_object_set(e.iso(), object, rt::ptr(key.string(e)?), value, &mut written))?;
    Ok(written)
}
/// Drops the own accessor `key` of `object`, if it has one.
unsafe fn drop_accessor(e: E, object: abi::Value, key: &rt::Key) -> bool {
    let Some(meta) = e.state().meta(object) else { return false };
    let Some(at) = meta.accessors.iter().position(|a| a.key == *key) else { return false };
    let a = meta.accessors.remove(at);
    abi::lithrt_gc_release(e.iso(), a.getter);
    abi::lithrt_gc_release(e.iso(), a.setter);
    true
}

/// `object[key]` (getters run with `object` as `this`); a missing key is undefined.
pub(super) unsafe fn get(e: E, object: abi::Value, key: &rt::Key) -> Res<abi::Value> {
    if !rt::is_object(object) {
        return if rt::is_string(object) && *key == "length".into() {
            Ok(abi::Value::number(abi::lithrt_string_length(e.heap(), rt::ptr(object)) as f64))
        } else {
            Err(napi_object_expected)
        };
    }
    let mut string = None;
    match find(e, object, key, &mut string)? {
        Some((_, Own::Accessor { getter, .. })) if getter == abi::VAL_UNDEFINED => Ok(abi::VAL_UNDEFINED),
        Some((_, Own::Accessor { getter, .. })) => super::function::call_value(e, object, getter, &[]),
        Some((holder, Own::Data(_))) => load(e, holder, key, string),
        None if object == e.state().global => Ok(string.and_then(|k| rt::std_global_value(e, k)).unwrap_or(abi::VAL_UNDEFINED)),
        None => Ok(abi::VAL_UNDEFINED),
    }
}
/// `object[key] = value` (a setter on the emulated chain runs with `object` as `this`). As in Node, a property that cannot
/// be written, or added to a sealed object, stays as it is and the call succeeds.
pub(super) unsafe fn set(e: E, object: abi::Value, key: &rt::Key, value: abi::Value) -> Res {
    if !rt::is_object(object) {
        return Err(napi_object_expected);
    }
    // Check the emulated descriptors before passing the write to the runtime.
    if let Some(sealed) = e.state().meta(object).map(|m| m.sealed) {
        match find(e, object, key, &mut None)? {
            Some((_, Own::Accessor { setter, .. })) => {
                if setter != abi::VAL_UNDEFINED {
                    super::function::call_value(e, object, setter, &[value])?;
                }
                return Ok(());
            }
            Some((_, Own::Data(attributes))) if attributes & napi_writable == 0 => return Ok(()),
            Some((holder, _)) if holder == object => {}
            _ if sealed => return Ok(()),
            _ => {}
        }
    }
    store(e, object, key, value).map(|_| ())
}
unsafe fn has(e: E, object: abi::Value, key: &rt::Key, own_only: bool) -> Res<bool> {
    if !rt::is_object(object) {
        return Err(napi_object_expected);
    }
    if own_only {
        return Ok(own(e, object, key, &mut None)?.is_some());
    }
    let mut string = None;
    Ok(find(e, object, key, &mut string)?.is_some()
        || (object == e.state().global && string.and_then(|k| rt::std_global_value(e, k)).is_some()))
}
unsafe fn delete(e: E, object: abi::Value, key: &rt::Key) -> Res<bool> {
    if !rt::is_object(object) {
        return Err(napi_object_expected);
    }
    match own(e, object, key, &mut None)? {
        None => return Ok(true),
        Some(found) if found.attributes() & napi_configurable == 0 => return Ok(false),
        Some(_) => {}
    }
    remove(e, object, key)
}
/// Removes an own property, and what was recorded of it: one set again later is an ordinary one.
unsafe fn remove(e: E, object: abi::Value, key: &rt::Key) -> Res<bool> {
    if let (true, Some(index)) = (rt::is_array(object), key.index()) {
        // A hole reads as undefined; the runtime keeps arrays dense.
        array_set(e, object, index, abi::VAL_UNDEFINED)?;
    } else {
        let k = rt::ptr(key.string(e)?);
        // A receiver without dynamic storage can have a side-table accessor alone.
        if !abi::lithrt_object_ext_has(e.heap(), object, k) && drop_accessor(e, object, key) {
            return Ok(true);
        }
        if !abi::lithrt_object_delete(e.heap(), object, k) {
            return Ok(false);
        }
    }
    drop_accessor(e, object, key);
    if let Some(meta) = e.state().meta(object) {
        meta.attributes.remove(key);
    }
    Ok(true)
}

fn key_arg(e: E, key: napi_value) -> Res<rt::Key> {
    unsafe { rt::Key::of(e, e.value(key)?) }
}
fn object_arg(e: E, object: napi_value) -> Res<abi::Value> {
    let value = e.value(object)?;
    if !rt::is_object(value) {
        return Err(napi_object_expected);
    }
    Ok(value)
}

/// Own (and, with `inherited`, emulated-prototype) keys in order, with every requested attribute.
unsafe fn keys(e: E, object: abi::Value, inherited: bool, filter: napi_key_filter) -> Res<Vec<rt::Key>> {
    let required = filter & ALL_ATTRIBUTES;
    let state = e.state();
    let mut out = Vec::new();
    let mut visited = std::collections::HashSet::new();
    let mut current = object;
    loop {
        let list = abi::lithrt_object_own_keys(e.heap(), current, false, false, abi::BIRTH_REGISTER_ZCT);
        if list.0.is_null() {
            return Err(napi_generic_failure);
        }
        let list = list.value();
        let meta = state.meta(current);
        let kept = attribute_mask(e, current, meta.as_ref().is_some_and(|m| m.sealed));
        let mut visit = |key: rt::Key, default: napi_property_attributes| {
            // Even a non-enumerable own key shadows a prototype key.
            if !visited.insert(key.clone()) {
                return;
            }
            let attributes = meta.as_ref().and_then(|m| {
                m.accessor(&key).map(|a| a.attributes)
                    .or_else(|| m.attributes.get(&key).copied())
            });
            if attributes.map_or(default, |a| a & kept) & required == required {
                out.push(key);
            }
        };
        if rt::is_array(current) {
            // As V8, which lists the elements of a sealed or frozen array whatever the filter asks for.
            for i in 0..array_len(e, current) {
                visit(i.to_string().as_str().into(), ALL_ATTRIBUTES);
            }
            visit("length".into(), napi_writable & kept);
        }
        for i in 0..array_len(e, list) {
            let key = array_get(e, list, i);
            if rt::is_string(key) {
                visit(rt::Key::of(e, key)?, kept);
            }
        }
        if let Some(meta) = &meta {
            for a in &meta.accessors {
                visit(a.key.clone(), a.attributes);
            }
        }
        match meta {
            Some(meta) if inherited && meta.proto != abi::VAL_HOLE => current = meta.proto,
            _ => break,
        }
    }
    Ok(out)
}
unsafe fn key_array(e: E, keys: &[rt::Key], numbers: bool, result: *mut napi_value) -> Res {
    let length = u32::try_from(keys.len()).map_err(|_| napi_generic_failure)?;
    let array = abi::lithrt_array_new(e.heap(), abi::TYPE_VALUE_ARRAY, length, abi::BIRTH_REGISTER_ZCT);
    if array.0.is_null() {
        return Err(napi_generic_failure);
    }
    let handle = e.push(array.value());
    for (i, key) in keys.iter().enumerate() {
        let value = match key.index() {
            Some(n) if numbers => abi::Value::number(n as f64),
            _ => key.string(e)?,
        };
        array_set(e, array.value(), i as u32, value)?;
    }
    put(result, handle)
}

/// Defines one property (`napi_define_properties`, and a class's prototype and static members) as [[DefineOwnProperty]]
/// does: no setter runs, and one that is not configurable only takes what ES allows.
pub(super) unsafe fn define(e: E, object: abi::Value, desc: &napi_property_descriptor) -> Res {
    let key = if !desc.utf8name.is_null() {
        rt::Key::from(rt::c_str(desc.utf8name)?.as_str())
    } else if !desc.name.is_null() {
        rt::Key::of(e, e.value(desc.name)?)?
    } else {
        return Err(napi_name_expected);
    };
    let attributes = desc.attributes & ALL_ATTRIBUTES;
    let function = |cb: napi_callback| -> Res<abi::Value> {
        let f = super::function::new_function(e, "", cb, desc.data)?;
        e.push(f);
        Ok(f)
    };
    let accessor = desc.getter.is_some() || desc.setter.is_some();
    let value = if accessor {
        abi::VAL_UNDEFINED
    } else if desc.method.is_some() {
        function(desc.method)?
    } else {
        e.value(desc.value)?
    };
    let mut string = None;
    let old = own(e, object, &key, &mut string)?;
    let present = old.is_some();
    match old {
        None if e.state().meta(object).is_some_and(|m| m.sealed) || abi::lithrt_object_is_frozen(e.heap(), object) => {
            return Err(napi_invalid_arg);
        }
        Some(old) if old.attributes() & napi_configurable == 0 => {
            let Own::Data(old) = old else { return Err(napi_invalid_arg) };
            if accessor || attributes & napi_configurable != 0 || (attributes ^ old) & napi_enumerable != 0 {
                return Err(napi_invalid_arg);
            }
            if old & napi_writable == 0 {
                let previous = load(e, object, &key, string)?;
                // SameValue distinguishes the two zeros. ABI numbers have canonical NaNs.
                let same = if previous.is_number() && value.is_number() {
                    previous.as_number().to_bits() == value.as_number().to_bits()
                } else {
                    abi::lithrt_value_strict_equals(e.heap(), previous, value)
                };
                return if attributes & napi_writable == 0 && same { Ok(()) } else { Err(napi_invalid_arg) };
            }
        }
        _ => {}
    }
    if accessor {
        let side = |cb: napi_callback| if cb.is_none() { Ok(abi::VAL_UNDEFINED) } else { function(cb) };
        let (getter, setter) = (side(desc.getter)?, side(desc.setter)?);
        if rt::is_array(object) && key.index().is_some() {
            if !store(e, object, &key, abi::VAL_UNDEFINED)? {
                return Err(napi_invalid_arg);
            }
        } else {
            // Keep a dynamic key in insertion order, even across data/accessor changes. The ext write
            // cannot invoke a setter. Declared members still have to allow deletion.
            let k = rt::ptr(key.string(e)?);
            if present && !abi::lithrt_object_ext_has(e.heap(), object, k) {
                if !remove(e, object, &key)? {
                    return Err(napi_invalid_arg);
                }
            } else if !abi::lithrt_object_ext_set(e.heap(), object, k, abi::VAL_UNDEFINED) && present {
                return Err(napi_invalid_arg);
            }
        }
        drop_accessor(e, object, &key);
        let meta = e.state().meta_or_insert(object).ok_or(napi_object_expected)?;
        meta.attributes.remove(&key);
        abi::lithrt_gc_retain(getter);
        abi::lithrt_gc_retain(setter);
        meta.accessors.push(Accessor { key, getter, setter, attributes: attributes & !napi_writable });
        return Ok(());
    }
    if !store(e, object, &key, value)? {
        // Node: a full data property goes through CreateDataProperty, which throws where the length is fixed.
        if let (true, Some(index), ALL_ATTRIBUTES) = (rt::is_array(object), key.index(), attributes) {
            return super::error::throw_new(e, "TypeError", &format!("Cannot add property {index}, object is not extensible"));
        }
        // ArraySetLength still applies writable: false after a partially blocked truncation.
        if rt::is_array(object) && key == "length".into() && attributes & napi_writable == 0 {
            e.state().meta_or_insert(object).ok_or(napi_object_expected)?.set_attributes(key, attributes);
        }
        return Err(napi_invalid_arg);
    }
    drop_accessor(e, object, &key);
    if attributes != ALL_ATTRIBUTES {
        e.state().meta_or_insert(object).ok_or(napi_object_expected)?.set_attributes(key, attributes);
    } else if let Some(meta) = e.state().meta(object) {
        meta.set_attributes(key, attributes);
    }
    Ok(())
}

napi! {
    fn napi_create_object(env, result: *mut napi_value) {
        arg(result)?;
        let record = rt::record(env.iso()).ok_or(napi_generic_failure)?;
        put(result, env.push_owned(record))
    }
    fn napi_get_prototype(env, object: napi_value, result: *mut napi_value) {
        arg(result)?;
        let object = object_arg(env, object)?;
        let state = env.state();
        let proto = match state.meta(object) {
            Some(meta) if meta.proto != abi::VAL_HOLE => meta.proto,
            _ => {
                if state.object_proto == abi::VAL_HOLE {
                    state.object_proto = rt::record(env.iso()).ok_or(napi_generic_failure)?;
                }
                state.object_proto
            }
        };
        put(result, env.push(proto))
    }
    fn napi_create_array(env, result: *mut napi_value) {
        arg(result)?;
        let array = abi::lithrt_array_new(env.heap(), abi::TYPE_VALUE_ARRAY, 0, abi::BIRTH_REGISTER_ZCT);
        if array.0.is_null() {
            return Err(napi_generic_failure);
        }
        put(result, env.push(array.value()))
    }
    fn napi_create_array_with_length(env, length: usize, result: *mut napi_value) {
        arg(result)?;
        let length = u32::try_from(length).map_err(|_| napi_invalid_arg)?;
        let array = abi::lithrt_array_new(env.heap(), abi::TYPE_VALUE_ARRAY, length, abi::BIRTH_REGISTER_ZCT);
        if array.0.is_null() {
            return Err(napi_generic_failure);
        }
        put(result, env.push(array.value()))
    }
    fn napi_get_array_length(env, value: napi_value, result: *mut u32) {
        let array = env.value(value)?;
        if !rt::is_array(array) {
            return Err(napi_array_expected);
        }
        put(result, array_len(env, array))
    }
    fn napi_is_array(env, value: napi_value, result: *mut bool) {
        put(result, rt::is_array(env.value(value)?))
    }
    fn napi_create_date(env, time: f64, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let date = super::projection::hook(env, "date", &[abi::Value::number(time)])?;
        put(result, env.push(date))
    }
    fn napi_is_date(env, value: napi_value, is_date: *mut bool) {
        put(is_date, rt::brand(env, env.value(value)?) == abi::STD_BRAND_DATE)
    }
    fn napi_get_date_value(env, value: napi_value, result: *mut f64) {
        env.preamble()?;
        let date = env.value(value)?;
        if rt::brand(env, date) != abi::STD_BRAND_DATE {
            return Err(napi_date_expected);
        }
        put(result, super::projection::hook(env, "time", &[date])?.as_number())
    }
    /// for-in order: own enumerable keys, then the emulated prototypes'; numbers as strings.
    fn napi_get_property_names(env, object: napi_value, result: *mut napi_value) {
        arg(result)?;
        let object = object_arg(env, object)?;
        let names = keys(env, object, true, napi_enumerable)?;
        key_array(env, &names, false, result)
    }
    fn napi_get_all_property_names(env, object: napi_value, key_mode: napi_key_collection_mode, key_filter: napi_key_filter, key_conversion: napi_key_conversion, result: *mut napi_value) {
        arg(result)?;
        let object = object_arg(env, object)?;
        let names = if key_filter & napi_key_skip_strings != 0 {
            Vec::new()
        } else {
            keys(env, object, key_mode == 0, key_filter)?
        };
        key_array(env, &names, key_conversion == napi_key_keep_numbers, result)
    }
    fn napi_set_property(env, object: napi_value, key: napi_value, value: napi_value) {
        env.preamble()?;
        let (o, k, v) = (env.value(object)?, key_arg(env, key)?, env.value(value)?);
        set(env, o, &k, v)
    }
    fn napi_get_property(env, object: napi_value, key: napi_value, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let (o, k) = (env.value(object)?, key_arg(env, key)?);
        let v = get(env, o, &k)?;
        put(result, env.push(v))
    }
    fn napi_has_property(env, object: napi_value, key: napi_value, result: *mut bool) {
        env.preamble()?;
        arg(result)?;
        let (o, k) = (env.value(object)?, key_arg(env, key)?);
        put(result, has(env, o, &k, false)?)
    }
    fn napi_delete_property(env, object: napi_value, key: napi_value, result: *mut bool) {
        env.preamble()?;
        let (o, k) = (env.value(object)?, key_arg(env, key)?);
        let deleted = delete(env, o, &k)?;
        if !result.is_null() {
            result.write(deleted);
        }
        Ok(())
    }
    fn napi_has_own_property(env, object: napi_value, key: napi_value, result: *mut bool) {
        env.preamble()?;
        arg(result)?;
        let o = env.value(object)?;
        let k = env.value(key)?;
        if !rt::is_string(k) {
            return Err(napi_name_expected);
        }
        put(result, has(env, o, &rt::Key::of(env, k)?, true)?)
    }
    fn napi_set_named_property(env, object: napi_value, utf8name: *const c_char, value: napi_value) {
        env.preamble()?;
        let (o, k, v) = (env.value(object)?, rt::Key::from(rt::c_str(utf8name)?.as_str()), env.value(value)?);
        set(env, o, &k, v)
    }
    fn napi_get_named_property(env, object: napi_value, utf8name: *const c_char, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let (o, k) = (env.value(object)?, rt::Key::from(rt::c_str(utf8name)?.as_str()));
        let v = get(env, o, &k)?;
        put(result, env.push(v))
    }
    fn napi_has_named_property(env, object: napi_value, utf8name: *const c_char, result: *mut bool) {
        env.preamble()?;
        arg(result)?;
        let (o, k) = (env.value(object)?, rt::Key::from(rt::c_str(utf8name)?.as_str()));
        put(result, has(env, o, &k, false)?)
    }
    fn napi_set_element(env, object: napi_value, index: u32, value: napi_value) {
        env.preamble()?;
        let (o, v) = (env.value(object)?, env.value(value)?);
        set(env, o, &index.to_string().as_str().into(), v)
    }
    fn napi_get_element(env, object: napi_value, index: u32, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let o = env.value(object)?;
        let v = get(env, o, &index.to_string().as_str().into())?;
        put(result, env.push(v))
    }
    fn napi_has_element(env, object: napi_value, index: u32, result: *mut bool) {
        env.preamble()?;
        arg(result)?;
        let o = env.value(object)?;
        put(result, has(env, o, &index.to_string().as_str().into(), false)?)
    }
    fn napi_delete_element(env, object: napi_value, index: u32, result: *mut bool) {
        env.preamble()?;
        let o = env.value(object)?;
        let deleted = delete(env, o, &index.to_string().as_str().into())?;
        if !result.is_null() {
            result.write(deleted);
        }
        Ok(())
    }
    fn napi_define_properties(env, object: napi_value, property_count: usize, properties: *const napi_property_descriptor) {
        env.preamble()?;
        let o = object_arg(env, object)?;
        if property_count > 0 {
            arg(properties)?;
        }
        for i in 0..property_count {
            define(env, o, &*properties.add(i))?;
        }
        Ok(())
    }
    fn napi_object_freeze(env, object: napi_value) {
        env.preamble()?;
        let o = object_arg(env, object)?;
        abi::lithrt_object_freeze(env.heap(), o);
        if let Some(meta) = env.state().meta_or_insert(o) {
            meta.sealed = true;
        }
        Ok(())
    }
    fn napi_object_seal(env, object: napi_value) {
        env.preamble()?;
        let o = object_arg(env, object)?;
        env.state().meta_or_insert(o).ok_or(napi_object_expected)?.sealed = true;
        Ok(())
    }
}
