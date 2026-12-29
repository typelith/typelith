//! The raw JNI seam: `JNIEnv` / `JavaVM` function-table slots (jni.h order, checked by a test that rebuilds the table from
//! its regular structure), `jvalue`, and [`Env`], whose methods are the only places this module calls through the table.
//! Every method assumes what [`Env::from_raw`] promises: a live `JNIEnv*` of the calling thread.
use std::ffi::{c_char, c_void, CString};

pub type JObject = *mut c_void;
pub type JMethodId = *mut c_void;
pub type JFieldId = *mut c_void;

/// jni.h's `jvalue` (8 bytes: every member starts at offset 0).
#[repr(C)]
#[derive(Clone, Copy)]
pub union JValue {
    pub z: u8,
    pub b: i8,
    pub c: u16,
    pub s: i16,
    pub i: i32,
    pub j: i64,
    pub f: f32,
    pub d: f64,
    pub l: JObject,
}

impl JValue {
    pub const ZERO: JValue = JValue { j: 0 };
    pub fn obj(l: JObject) -> JValue {
        let mut v = JValue::ZERO;
        v.l = l;
        v
    }
}

/// Slots of `JNINativeInterface` (0..=3 reserved) and `JNIInvokeInterface` (0..=2 reserved).
pub mod slot {
    pub const FIND_CLASS: usize = 6;
    pub const EXCEPTION_OCCURRED: usize = 15;
    pub const EXCEPTION_CLEAR: usize = 17;
    pub const PUSH_LOCAL_FRAME: usize = 19;
    pub const POP_LOCAL_FRAME: usize = 20;
    pub const NEW_GLOBAL_REF: usize = 21;
    pub const DELETE_GLOBAL_REF: usize = 22;
    pub const DELETE_LOCAL_REF: usize = 23;
    pub const IS_SAME_OBJECT: usize = 24;
    pub const NEW_OBJECT_A: usize = 30;
    pub const IS_INSTANCE_OF: usize = 32;
    pub const GET_METHOD_ID: usize = 33;
    /// `Call<T>MethodA` = CALL_A + 3 · index of T in [`super::RET_ORDER`].
    pub const CALL_A: usize = 36;
    pub const GET_FIELD_ID: usize = 94;
    /// `Get<T>Field` / `Set<T>Field` = base + index of T in [`super::RET_ORDER`] (no Void).
    pub const GET_FIELD: usize = 95;
    pub const SET_FIELD: usize = 104;
    pub const GET_STATIC_METHOD_ID: usize = 113;
    pub const CALL_STATIC_A: usize = 116;
    pub const GET_STATIC_FIELD_ID: usize = 144;
    pub const GET_STATIC_FIELD: usize = 145;
    pub const SET_STATIC_FIELD: usize = 154;
    pub const NEW_STRING: usize = 163;
    pub const GET_STRING_LENGTH: usize = 164;
    pub const GET_ARRAY_LENGTH: usize = 171;
    pub const NEW_OBJECT_ARRAY: usize = 172;
    pub const GET_OBJECT_ARRAY_ELEMENT: usize = 173;
    pub const SET_OBJECT_ARRAY_ELEMENT: usize = 174;
    /// `New<P>Array` / `Get<P>ArrayRegion` / `Set<P>ArrayRegion` = base + index of P in [`super::PRIM_ORDER`].
    pub const NEW_PRIM_ARRAY: usize = 175;
    pub const GET_ARRAY_REGION: usize = 199;
    pub const SET_ARRAY_REGION: usize = 207;
    pub const REGISTER_NATIVES: usize = 215;
    pub const GET_STRING_REGION: usize = 220;
    pub const EXCEPTION_CHECK: usize = 228;
    pub const GET_DIRECT_BUFFER_ADDRESS: usize = 230;
    pub const GET_DIRECT_BUFFER_CAPACITY: usize = 231;
    pub const VM_ATTACH_CURRENT_THREAD: usize = 4;
    pub const VM_DETACH_CURRENT_THREAD: usize = 5;
    pub const VM_GET_ENV: usize = 6;
}

/// Object, Boolean, Byte, Char, Short, Int, Long, Float, Double, Void: the order of the typed slot families.
pub const RET_ORDER: [u8; 10] = *b"LZBCSIJFDV";
/// Boolean … Double: the order of the primitive array families.
pub const PRIM_ORDER: [u8; 8] = *b"ZBCSIJFD";

pub const JNI_VERSION_1_6: i32 = 0x0001_0006;
pub const JNI_OK: i32 = 0;
pub const JNI_EDETACHED: i32 = -2;

/// The result kind of a descriptor (`L` for objects and arrays).
pub fn ret_kind(desc: &str) -> u8 {
    let r = desc.rsplit(')').next().unwrap_or(desc).as_bytes();
    match r.first() {
        Some(b'[') | Some(b'L') | None => b'L',
        Some(&c) => c,
    }
}

fn family(kind: u8) -> usize {
    RET_ORDER.iter().position(|&k| k == kind).expect("a JNI type letter")
}
fn prim_index(kind: u8) -> usize {
    PRIM_ORDER.iter().position(|&k| k == kind).expect("a primitive type letter")
}

#[repr(C)]
pub struct NativeMethod {
    pub name: *const c_char,
    pub signature: *const c_char,
    pub func: *mut c_void,
}

/// The function at `index` of the table that `obj` (a `JNIEnv*` or `JavaVM*`) points to.
///
/// # Safety
/// `obj` is a live JNIEnv / JavaVM, and `F` is the C signature of that slot.
pub(crate) unsafe fn func<F: Copy>(obj: *mut c_void, index: usize) -> F {
    debug_assert_eq!(std::mem::size_of::<F>(), std::mem::size_of::<*const c_void>());
    let table = unsafe { *obj.cast::<*const *const c_void>() };
    let p = unsafe { *table.add(index) };
    unsafe { std::mem::transmute_copy::<*const c_void, F>(&p) }
}

/// A `JNIEnv*` of the calling thread.
#[derive(Clone, Copy)]
pub struct Env(*mut c_void);

fn cstr(s: &str) -> CString {
    // descriptors and member names never hold NUL; a corrupt table yields an empty name the VM refuses
    CString::new(s).unwrap_or_default()
}

macro_rules! call_typed {
    ($self:ident, $slot:expr, $kind:expr, ($($p:ty),*), ($($a:expr),*)) => {{
        let i = $slot;
        // a live env; each arm is the jni.h signature of the slot family member it selects
        unsafe {
            match $kind {
                b'L' => JValue::obj(func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> JObject>($self.0, i)($self.0, $($a),*)),
                b'Z' => { let mut v = JValue::ZERO; v.z = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> u8>($self.0, i)($self.0, $($a),*); v }
                b'B' => { let mut v = JValue::ZERO; v.b = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> i8>($self.0, i)($self.0, $($a),*); v }
                b'C' => { let mut v = JValue::ZERO; v.c = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> u16>($self.0, i)($self.0, $($a),*); v }
                b'S' => { let mut v = JValue::ZERO; v.s = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> i16>($self.0, i)($self.0, $($a),*); v }
                b'I' => { let mut v = JValue::ZERO; v.i = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> i32>($self.0, i)($self.0, $($a),*); v }
                b'J' => { let mut v = JValue::ZERO; v.j = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> i64>($self.0, i)($self.0, $($a),*); v }
                b'F' => { let mut v = JValue::ZERO; v.f = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> f32>($self.0, i)($self.0, $($a),*); v }
                b'D' => { let mut v = JValue::ZERO; v.d = func::<unsafe extern "C" fn(*mut c_void, $($p),*) -> f64>($self.0, i)($self.0, $($a),*); v }
                _ => { func::<unsafe extern "C" fn(*mut c_void, $($p),*)>($self.0, i)($self.0, $($a),*); JValue::ZERO }
            }
        }
    }};
}

macro_rules! set_typed {
    ($self:ident, $slot:expr, $kind:expr, $target:expr, $field:expr, $v:expr) => {{
        let i = $slot;
        let (t, f, v) = ($target, $field, $v);
        // a live env; each arm is the jni.h signature of Set<T>Field / SetStatic<T>Field
        unsafe {
            match $kind {
                b'L' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, JObject)>($self.0, i)($self.0, t, f, v.l),
                b'Z' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, u8)>($self.0, i)($self.0, t, f, v.z),
                b'B' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, i8)>($self.0, i)($self.0, t, f, v.b),
                b'C' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, u16)>($self.0, i)($self.0, t, f, v.c),
                b'S' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, i16)>($self.0, i)($self.0, t, f, v.s),
                b'I' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, i32)>($self.0, i)($self.0, t, f, v.i),
                b'J' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, i64)>($self.0, i)($self.0, t, f, v.j),
                b'F' => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, f32)>($self.0, i)($self.0, t, f, v.f),
                _ => func::<unsafe extern "C" fn(*mut c_void, JObject, JFieldId, f64)>($self.0, i)($self.0, t, f, v.d),
            }
        }
    }};
}

impl Env {
    /// # Safety
    /// `env` is a live `JNIEnv*` of the calling thread for as long as the `Env` is used.
    pub unsafe fn from_raw(env: *mut c_void) -> Env {
        Env(env)
    }
    pub fn raw(self) -> *mut c_void {
        self.0
    }

    pub fn find_class(self, name: &str) -> JObject {
        let n = cstr(name);
        // a live env; FindClass(env, const char*)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, *const c_char) -> JObject>(self.0, slot::FIND_CLASS)(self.0, n.as_ptr()) }
    }
    pub fn exception_check(self) -> bool {
        // a live env; ExceptionCheck(env)
        unsafe { func::<unsafe extern "C" fn(*mut c_void) -> u8>(self.0, slot::EXCEPTION_CHECK)(self.0) != 0 }
    }
    /// The pending throwable (a local ref), cleared; None when nothing is pending.
    pub fn take_exception(self) -> Option<JObject> {
        if !self.exception_check() {
            return None;
        }
        // a live env with a pending exception; ExceptionOccurred / ExceptionClear
        unsafe {
            let t = func::<unsafe extern "C" fn(*mut c_void) -> JObject>(self.0, slot::EXCEPTION_OCCURRED)(self.0);
            func::<unsafe extern "C" fn(*mut c_void)>(self.0, slot::EXCEPTION_CLEAR)(self.0);
            Some(t)
        }
    }
    pub fn push_frame(self, capacity: i32) -> bool {
        // a live env; PushLocalFrame(env, jint)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, i32) -> i32>(self.0, slot::PUSH_LOCAL_FRAME)(self.0, capacity) == JNI_OK }
    }
    pub fn pop_frame(self) {
        // a live env with a pushed frame; PopLocalFrame(env, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject) -> JObject>(self.0, slot::POP_LOCAL_FRAME)(self.0, std::ptr::null_mut()) };
    }
    /// # Safety
    /// o must be null or a live local or global reference in this VM.
    pub unsafe fn new_global(self, o: JObject) -> JObject {
        // a live env; NewGlobalRef(env, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject) -> JObject>(self.0, slot::NEW_GLOBAL_REF)(self.0, o) }
    }
    /// # Safety
    /// o must be an owned global reference with no remaining users.
    pub unsafe fn delete_global(self, o: JObject) {
        // a live env and a GlobalRef this module made; DeleteGlobalRef(env, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject)>(self.0, slot::DELETE_GLOBAL_REF)(self.0, o) }
    }
    /// # Safety
    /// o must be a local reference of this thread with no remaining users.
    pub unsafe fn delete_local(self, o: JObject) {
        // a live env; DeleteLocalRef(env, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject)>(self.0, slot::DELETE_LOCAL_REF)(self.0, o) }
    }
    /// # Safety
    /// Both arguments must be live references in this VM or null.
    pub unsafe fn same(self, a: JObject, b: JObject) -> bool {
        // a live env; IsSameObject(env, jobject, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, JObject) -> u8>(self.0, slot::IS_SAME_OBJECT)(self.0, a, b) != 0 }
    }
    /// # Safety
    /// class must be a live class reference and o a live reference or null.
    pub unsafe fn instance_of(self, o: JObject, class: JObject) -> bool {
        // a live env; IsInstanceOf(env, jobject, jclass)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, JObject) -> u8>(self.0, slot::IS_INSTANCE_OF)(self.0, o, class) != 0 }
    }
    /// # Safety
    /// class must be a live class reference in this VM.
    pub unsafe fn method_id(self, class: JObject, name: &str, desc: &str, is_static: bool) -> JMethodId {
        let (n, d) = (cstr(name), cstr(desc));
        let s = if is_static { slot::GET_STATIC_METHOD_ID } else { slot::GET_METHOD_ID };
        // a live env; Get(Static)MethodID(env, jclass, const char*, const char*)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, *const c_char, *const c_char) -> JMethodId>(self.0, s)(self.0, class, n.as_ptr(), d.as_ptr()) }
    }
    /// # Safety
    /// class must be a live class reference in this VM.
    pub unsafe fn field_id(self, class: JObject, name: &str, desc: &str, is_static: bool) -> JFieldId {
        let (n, d) = (cstr(name), cstr(desc));
        let s = if is_static { slot::GET_STATIC_FIELD_ID } else { slot::GET_FIELD_ID };
        // a live env; Get(Static)FieldID(env, jclass, const char*, const char*)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, *const c_char, *const c_char) -> JFieldId>(self.0, s)(self.0, class, n.as_ptr(), d.as_ptr()) }
    }
    /// `Call<kind>MethodA(obj, m, args)`.
    /// # Safety
    /// obj must be a live receiver for m. Its descriptor must match args and the return kind.
    pub unsafe fn call(self, kind: u8, obj: JObject, m: JMethodId, args: &[JValue]) -> JValue {
        let a = args.as_ptr();
        call_typed!(self, slot::CALL_A + 3 * family(kind), kind, (JObject, JMethodId, *const JValue), (obj, m, a))
    }
    /// `CallStatic<kind>MethodA(class, m, args)`.
    /// # Safety
    /// class must be the live class for static method m. Its descriptor must match args and the return kind.
    pub unsafe fn call_static(self, kind: u8, class: JObject, m: JMethodId, args: &[JValue]) -> JValue {
        let a = args.as_ptr();
        call_typed!(self, slot::CALL_STATIC_A + 3 * family(kind), kind, (JObject, JMethodId, *const JValue), (class, m, a))
    }
    /// # Safety
    /// class must be live and m its constructor with a descriptor matching args.
    pub unsafe fn new_object(self, class: JObject, m: JMethodId, args: &[JValue]) -> JObject {
        // a live env; NewObjectA(env, jclass, jmethodID, const jvalue*)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, JMethodId, *const JValue) -> JObject>(self.0, slot::NEW_OBJECT_A)(self.0, class, m, args.as_ptr()) }
    }
    /// `Get<kind>Field(obj, f)` / `GetStatic<kind>Field(class, f)`.
    /// # Safety
    /// target must be a live receiver or class matching f, its kind and staticness.
    pub unsafe fn get_field(self, kind: u8, target: JObject, f: JFieldId, is_static: bool) -> JValue {
        let base = if is_static { slot::GET_STATIC_FIELD } else { slot::GET_FIELD };
        call_typed!(self, base + family(kind), kind, (JObject, JFieldId), (target, f))
    }
    /// # Safety
    /// target must be a live receiver or class matching f, its kind and staticness. v must match the field type.
    pub unsafe fn set_field(self, kind: u8, target: JObject, f: JFieldId, is_static: bool, v: JValue) {
        let base = if is_static { slot::SET_STATIC_FIELD } else { slot::SET_FIELD };
        set_typed!(self, base + family(kind), kind, target, f, v)
    }
    pub fn new_string(self, units: &[u16]) -> JObject {
        // a live env; NewString(env, const jchar*, jsize)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, *const u16, i32) -> JObject>(self.0, slot::NEW_STRING)(self.0, units.as_ptr(), units.len() as i32) }
    }
    /// # Safety
    /// s must be a live Java string.
    pub unsafe fn string_units(self, s: JObject) -> Vec<u16> {
        // a live env and a jstring; GetStringLength / GetStringRegion
        unsafe {
            let n = func::<unsafe extern "C" fn(*mut c_void, JObject) -> i32>(self.0, slot::GET_STRING_LENGTH)(self.0, s).max(0) as usize;
            let mut out = vec![0u16; n];
            func::<unsafe extern "C" fn(*mut c_void, JObject, i32, i32, *mut u16)>(self.0, slot::GET_STRING_REGION)(self.0, s, 0, n as i32, out.as_mut_ptr());
            out
        }
    }
    /// # Safety
    /// a must be a live Java array.
    pub unsafe fn array_len(self, a: JObject) -> usize {
        // a live env and a Java array; GetArrayLength
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject) -> i32>(self.0, slot::GET_ARRAY_LENGTH)(self.0, a).max(0) as usize }
    }
    /// # Safety
    /// class must be a live reference to the element class.
    pub unsafe fn new_object_array(self, len: usize, class: JObject) -> JObject {
        // a live env; NewObjectArray(env, jsize, jclass, jobject)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, i32, JObject, JObject) -> JObject>(self.0, slot::NEW_OBJECT_ARRAY)(self.0, len as i32, class, std::ptr::null_mut()) }
    }
    /// # Safety
    /// a must be a live Java object array.
    pub unsafe fn array_get(self, a: JObject, i: usize) -> JObject {
        // a live env and an object array; GetObjectArrayElement
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, i32) -> JObject>(self.0, slot::GET_OBJECT_ARRAY_ELEMENT)(self.0, a, i as i32) }
    }
    /// # Safety
    /// a must be a live Java object array and v a live reference or null.
    pub unsafe fn array_set(self, a: JObject, i: usize, v: JObject) {
        // a live env and an object array; SetObjectArrayElement
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, i32, JObject)>(self.0, slot::SET_OBJECT_ARRAY_ELEMENT)(self.0, a, i as i32, v) }
    }
    pub fn new_prim_array(self, kind: u8, len: usize) -> JObject {
        // a live env; New<P>Array(env, jsize)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, i32) -> JObject>(self.0, slot::NEW_PRIM_ARRAY + prim_index(kind))(self.0, len as i32) }
    }
    /// `Get<P>ArrayRegion` into `out`, whose element width is P's (bytes, as `len` elements).
    /// # Safety
    /// a must be a live array of kind with at least len elements. out must be aligned and writable for len such elements.
    pub unsafe fn prim_region_get(self, kind: u8, a: JObject, len: usize, out: *mut c_void) {
        // a live env, a P[] of at least len elements and out with room for them; Get<P>ArrayRegion
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, i32, i32, *mut c_void)>(self.0, slot::GET_ARRAY_REGION + prim_index(kind))(self.0, a, 0, len as i32, out) }
    }
    /// # Safety
    /// a must be a live array of kind with at least len elements. data must be aligned and readable for len such elements.
    pub unsafe fn prim_region_set(self, kind: u8, a: JObject, len: usize, data: *const c_void) {
        // a live env, a P[] of len elements and data holding them; Set<P>ArrayRegion
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, i32, i32, *const c_void)>(self.0, slot::SET_ARRAY_REGION + prim_index(kind))(self.0, a, 0, len as i32, data) }
    }
    /// # Safety
    /// class must be live. Names and descriptors must be valid C strings and functions must have the declared JNI ABI.
    pub unsafe fn register_natives(self, class: JObject, methods: &[NativeMethod]) -> bool {
        // a live env; RegisterNatives(env, jclass, const JNINativeMethod*, jint)
        unsafe { func::<unsafe extern "C" fn(*mut c_void, JObject, *const NativeMethod, i32) -> i32>(self.0, slot::REGISTER_NATIVES)(self.0, class, methods.as_ptr(), methods.len() as i32) == JNI_OK }
    }
    /// The memory of a direct `java.nio.ByteBuffer`; None for any other buffer.
    /// # Safety
    /// buffer must be a live ByteBuffer whose memory nobody frees or writes while the slice is used.
    pub unsafe fn direct_buffer<'a>(self, buffer: JObject) -> Option<&'a [u8]> {
        // a live env and buffer; void* GetDirectBufferAddress(env, buf), jlong GetDirectBufferCapacity(env, buf)
        unsafe {
            let data = func::<unsafe extern "C" fn(*mut c_void, JObject) -> *const u8>(self.0, slot::GET_DIRECT_BUFFER_ADDRESS)(self.0, buffer);
            let len = func::<unsafe extern "C" fn(*mut c_void, JObject) -> i64>(self.0, slot::GET_DIRECT_BUFFER_CAPACITY)(self.0, buffer);
            (!data.is_null() && len >= 0).then(|| std::slice::from_raw_parts(data, len as usize))
        }
    }
}

/// A `JavaVM*`.
#[derive(Clone, Copy)]
pub struct Vm(pub(crate) *mut c_void);
// SAFETY: a JavaVM is process-wide and its invoke interface is thread-safe (jni.h).
unsafe impl Send for Vm {}
unsafe impl Sync for Vm {}

impl Vm {
    /// The calling thread's env, or None when it is not attached.
    pub fn get_env(self) -> Option<Env> {
        let mut env: *mut c_void = std::ptr::null_mut();
        // a live VM; GetEnv(vm, void**, jint)
        let rc = unsafe { func::<unsafe extern "C" fn(*mut c_void, *mut *mut c_void, i32) -> i32>(self.0, slot::VM_GET_ENV)(self.0, &mut env, JNI_VERSION_1_6) };
        (rc == JNI_OK && !env.is_null()).then_some(Env(env))
    }
    pub fn attach(self) -> Option<Env> {
        let mut env: *mut c_void = std::ptr::null_mut();
        // a live VM; AttachCurrentThread(vm, JNIEnv**, void*)
        let rc = unsafe { func::<unsafe extern "C" fn(*mut c_void, *mut *mut c_void, *mut c_void) -> i32>(self.0, slot::VM_ATTACH_CURRENT_THREAD)(self.0, &mut env, std::ptr::null_mut()) };
        (rc == JNI_OK && !env.is_null()).then_some(Env(env))
    }
    pub fn detach(self) {
        // a live VM, called by a thread this module attached; DetachCurrentThread(vm)
        unsafe { func::<unsafe extern "C" fn(*mut c_void) -> i32>(self.0, slot::VM_DETACH_CURRENT_THREAD)(self.0) };
    }
}

/// jni.h's JNINativeInterface member names in table order, rebuilt from the header's regular structure (tests and the
/// fake env place functions by name).
pub fn jni_h_order() -> Vec<String> {
    let mut t: Vec<String> = ["r0", "r1", "r2", "r3"].map(String::from).to_vec();
    let push = |t: &mut Vec<String>, names: &[&str]| t.extend(names.iter().map(|s| s.to_string()));
    push(&mut t, &["GetVersion", "DefineClass", "FindClass", "FromReflectedMethod", "FromReflectedField", "ToReflectedMethod", "GetSuperclass", "IsAssignableFrom", "ToReflectedField", "Throw", "ThrowNew", "ExceptionOccurred", "ExceptionDescribe", "ExceptionClear", "FatalError", "PushLocalFrame", "PopLocalFrame", "NewGlobalRef", "DeleteGlobalRef", "DeleteLocalRef", "IsSameObject", "NewLocalRef", "EnsureLocalCapacity", "AllocObject", "NewObject", "NewObjectV", "NewObjectA", "GetObjectClass", "IsInstanceOf", "GetMethodID"]);
    let call_types = ["Object", "Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double", "Void"];
    let field_types = &call_types[..9];
    let prims = ["Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double"];
    let calls = |t: &mut Vec<String>, prefix: &str| {
        for ty in call_types {
            for suffix in ["", "V", "A"] {
                t.push(format!("{prefix}{ty}Method{suffix}"));
            }
        }
    };
    calls(&mut t, "Call");
    calls(&mut t, "CallNonvirtual");
    t.push("GetFieldID".into());
    field_types.iter().for_each(|ty| t.push(format!("Get{ty}Field")));
    field_types.iter().for_each(|ty| t.push(format!("Set{ty}Field")));
    t.push("GetStaticMethodID".into());
    calls(&mut t, "CallStatic");
    t.push("GetStaticFieldID".into());
    field_types.iter().for_each(|ty| t.push(format!("GetStatic{ty}Field")));
    field_types.iter().for_each(|ty| t.push(format!("SetStatic{ty}Field")));
    push(&mut t, &["NewString", "GetStringLength", "GetStringChars", "ReleaseStringChars", "NewStringUTF", "GetStringUTFLength", "GetStringUTFChars", "ReleaseStringUTFChars", "GetArrayLength", "NewObjectArray", "GetObjectArrayElement", "SetObjectArrayElement"]);
    for pattern in ["New{}Array", "Get{}ArrayElements", "Release{}ArrayElements", "Get{}ArrayRegion", "Set{}ArrayRegion"] {
        prims.iter().for_each(|ty| t.push(pattern.replace("{}", ty)));
    }
    push(&mut t, &["RegisterNatives", "UnregisterNatives", "MonitorEnter", "MonitorExit", "GetJavaVM", "GetStringRegion", "GetStringUTFRegion", "GetPrimitiveArrayCritical", "ReleasePrimitiveArrayCritical", "GetStringCritical", "ReleaseStringCritical", "NewWeakGlobalRef", "DeleteWeakGlobalRef", "ExceptionCheck", "NewDirectByteBuffer", "GetDirectBufferAddress", "GetDirectBufferCapacity", "GetObjectRefType"]);
    t
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slot_constants_follow_jni_h() {
        let t = jni_h_order();
        let at = |name: &str| t.iter().position(|n| n == name).unwrap();
        let names = ["Object", "Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double", "Void"];
        for (i, ty) in names.iter().enumerate() {
            assert_eq!(slot::CALL_A + 3 * i, at(&format!("Call{ty}MethodA")));
            assert_eq!(slot::CALL_STATIC_A + 3 * i, at(&format!("CallStatic{ty}MethodA")));
            if i < 9 {
                assert_eq!(slot::GET_FIELD + i, at(&format!("Get{ty}Field")));
                assert_eq!(slot::SET_FIELD + i, at(&format!("Set{ty}Field")));
                assert_eq!(slot::GET_STATIC_FIELD + i, at(&format!("GetStatic{ty}Field")));
                assert_eq!(slot::SET_STATIC_FIELD + i, at(&format!("SetStatic{ty}Field")));
            }
            if (1..9).contains(&i) {
                assert_eq!(slot::NEW_PRIM_ARRAY + i - 1, at(&format!("New{ty}Array")));
                assert_eq!(slot::GET_ARRAY_REGION + i - 1, at(&format!("Get{ty}ArrayRegion")));
                assert_eq!(slot::SET_ARRAY_REGION + i - 1, at(&format!("Set{ty}ArrayRegion")));
            }
        }
        for (s, n) in [(slot::FIND_CLASS, "FindClass"), (slot::EXCEPTION_OCCURRED, "ExceptionOccurred"), (slot::EXCEPTION_CLEAR, "ExceptionClear"), (slot::PUSH_LOCAL_FRAME, "PushLocalFrame"), (slot::POP_LOCAL_FRAME, "PopLocalFrame"), (slot::NEW_GLOBAL_REF, "NewGlobalRef"), (slot::DELETE_GLOBAL_REF, "DeleteGlobalRef"), (slot::DELETE_LOCAL_REF, "DeleteLocalRef"), (slot::IS_SAME_OBJECT, "IsSameObject"), (slot::NEW_OBJECT_A, "NewObjectA"), (slot::IS_INSTANCE_OF, "IsInstanceOf"), (slot::GET_METHOD_ID, "GetMethodID"), (slot::GET_FIELD_ID, "GetFieldID"), (slot::GET_STATIC_METHOD_ID, "GetStaticMethodID"), (slot::GET_STATIC_FIELD_ID, "GetStaticFieldID"), (slot::NEW_STRING, "NewString"), (slot::GET_STRING_LENGTH, "GetStringLength"), (slot::GET_ARRAY_LENGTH, "GetArrayLength"), (slot::NEW_OBJECT_ARRAY, "NewObjectArray"), (slot::GET_OBJECT_ARRAY_ELEMENT, "GetObjectArrayElement"), (slot::SET_OBJECT_ARRAY_ELEMENT, "SetObjectArrayElement"), (slot::REGISTER_NATIVES, "RegisterNatives"), (slot::GET_STRING_REGION, "GetStringRegion"), (slot::EXCEPTION_CHECK, "ExceptionCheck"), (slot::GET_DIRECT_BUFFER_ADDRESS, "GetDirectBufferAddress"), (slot::GET_DIRECT_BUFFER_CAPACITY, "GetDirectBufferCapacity")] {
            assert_eq!(s, at(n), "{n}");
        }
        assert_eq!(t.len(), 233);
        assert_eq!(ret_kind("(I)V"), b'V');
        assert_eq!(ret_kind("()[B"), b'L');
        assert_eq!(ret_kind("J"), b'J');
    }
}
