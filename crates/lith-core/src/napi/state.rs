//! Per-isolate Node-API state : the loaded environments, the object side table, the finalizer
//! queues and the exit state machine's driver.
//!
//! The side table: the runtime has no prototypes, accessors on plain objects, wraps or type tags, so every object Node-API
//! gives one of those to has a [`Meta`] keyed by its address. Each `Meta` owns one native weak record of the runtime's
//! unified weak table (lith-runtime gc/weak/native.rs): a lookup is valid only while that record still observes the
//! address (a freed and reused address is never mistaken for the old object), and the record's delivery, queued when
//! the object is freed by either the count or the cycle collector, hands the wrap finalizer to its environment. Nothing
//! here ever runs inside the collector: deliveries are taken and run at safe points ([`drain`]).
use super::{env::E, env::NapiEnv, types::*};
use lith_abi as abi;
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
};

/// A `napi_finalize` with its environment and arguments.
pub(super) struct Finalizer {
    pub(super) env: E,
    pub(super) cb: napi_finalize,
    pub(super) data: *mut c_void,
    pub(super) hint: *mut c_void,
}
impl Finalizer {
    pub(super) fn run(self) {
        let Some(cb) = self.cb else { return };
        let env = self.env;
        env.enter(|| unsafe { cb(env.0, self.data, self.hint) });
        env.uncaught("finalizer");
    }
}

/// The `data` word of a native weak record (a `Box<Delivery>` address).
pub(super) enum Delivery {
    Meta(*mut Meta),
    Finalize(Finalizer, u64),
}

pub(super) struct Accessor {
    pub(super) key: super::rt::Key,
    /// Function values with one count each, `VAL_UNDEFINED` when absent.
    pub(super) getter: abi::Value,
    pub(super) setter: abi::Value,
    /// `napi_enumerable | napi_configurable`, as defined.
    pub(super) attributes: napi_property_attributes,
}
pub(super) struct Meta {
    pub(super) addr: u64,
    pub(super) id: u64,
    pub(super) delivery: *mut Delivery,
    /// The emulated [[Prototype]] (one count), `VAL_HOLE` for the default.
    pub(super) proto: abi::Value,
    pub(super) accessors: Vec<Accessor>,
    /// Own data properties that lack one of the three attributes.
    pub(super) attributes: HashMap<super::rt::Key, napi_property_attributes>,
    pub(super) sealed: bool,
    /// `napi_wrap`: the native pointer is the finalizer's `data`.
    pub(super) wrap: Option<Finalizer>,
    pub(super) tag: Option<napi_type_tag>,
    pub(super) error: bool,
}
impl Meta {
    pub(super) fn accessor(&self, key: &super::rt::Key) -> Option<&Accessor> {
        self.accessors.iter().find(|a| a.key == *key)
    }
    /// Records the attributes of the own data property `key`; with all three it is an ordinary one.
    pub(super) fn set_attributes(&mut self, key: super::rt::Key, attributes: napi_property_attributes) {
        if attributes == ALL_ATTRIBUTES {
            self.attributes.remove(&key);
        } else {
            self.attributes.insert(key, attributes);
        }
    }
}

/// Releases of external buffers (`ExternalBytes::release`, called by the collector, possibly after a transfer on
/// another thread) only move the finalizer to `ready`; [`drain`] runs it.
pub(super) struct Sink(Mutex<SinkInner>);
struct SinkInner {
    open: bool,
    next: u64,
    live: HashMap<u64, Finalizer>,
    ready: Vec<Finalizer>,
}
// SAFETY: a Finalizer's pointers are only dereferenced on the isolate thread (drain); other threads only move them.
unsafe impl Send for Sink {}
unsafe impl Sync for Sink {}
struct ExtOwner {
    sink: Arc<Sink>,
    slot: u64,
}
impl Sink {
    /// The `owner` word of an external buffer whose release queues `fin`.
    pub(super) fn owner(self: &Arc<Self>, fin: Finalizer) -> *mut c_void {
        let mut inner = self.0.lock();
        inner.next += 1;
        let slot = inner.next;
        inner.live.insert(slot, fin);
        Box::into_raw(Box::new(ExtOwner { sink: self.clone(), slot })).cast()
    }
    /// Exit step 5: the finalizers of `env`'s buffers that are still alive.
    fn take_live(&self, env: E) -> Vec<Finalizer> {
        let mut inner = self.0.lock();
        let slots: Vec<u64> = inner.live.iter().filter(|(_, f)| f.env == env).map(|(&s, _)| s).collect();
        slots.into_iter().filter_map(|s| inner.live.remove(&s)).collect()
    }
}
pub(super) unsafe extern "C" fn release_external(owner: *mut c_void) {
    let owner = Box::from_raw(owner.cast::<ExtOwner>());
    let mut inner = owner.sink.0.lock();
    if let Some(fin) = inner.live.remove(&owner.slot) {
        if inner.open {
            inner.ready.push(fin);
        }
    }
}

/// The isolate's Node-API state, installed in the isolate's hook slot on first load (`lithrt_isolate_set_napi`); the
/// runtime calls [`teardown`] from `Isolate::drop` before the heap goes.
#[repr(C)]
pub struct IsolateNapi {
    hook: abi::NapiHook,
    pub(super) iso: *mut abi::Isolate,
    /// Load order; torn down in reverse.
    pub(super) envs: Vec<*mut NapiEnv>,
    pub(super) addons: HashMap<PathBuf, *mut NapiEnv>,
    pub(super) metas: HashMap<u64, *mut Meta>,
    pub(super) sink: Arc<Sink>,
    /// Addon code frames on the stack (any environment).
    pub(super) depth: u32,
    draining: bool,
    /// `napi_get_global`'s object (one count): own properties first, then the program's reflected std globals.
    pub(super) global: abi::Value,
    /// The prototype `napi_get_prototype` reports for objects without an emulated one (one count).
    pub(super) object_proto: abi::Value,
    /// `napi_adjust_external_memory`'s running total (separate from the runtime's own ExternalBytes accounting).
    pub(super) external_memory: i64,
}

/// The isolate's state, created on first use.
pub(super) unsafe fn of(iso: *mut abi::Isolate) -> *mut IsolateNapi {
    let hook = abi::lithrt_isolate_napi(iso);
    if !hook.is_null() {
        return hook.cast();
    }
    let state = Box::into_raw(Box::new(IsolateNapi {
        hook: abi::NapiHook { teardown, drain: after_collection },
        iso,
        envs: Vec::new(),
        addons: HashMap::new(),
        metas: HashMap::new(),
        sink: Arc::new(Sink(Mutex::new(SinkInner { open: true, next: 0, live: HashMap::new(), ready: Vec::new() }))),
        depth: 0,
        draining: false,
        global: abi::VAL_HOLE,
        object_proto: abi::VAL_HOLE,
        external_memory: 0,
    }));
    if !abi::lithrt_isolate_set_napi(iso, state.cast()) {
        drop(Box::from_raw(state));
        return abi::lithrt_isolate_napi(iso).cast();
    }
    state
}

impl IsolateNapi {
    /// The live side-table entry of `value`.
    pub(super) fn meta(&self, value: abi::Value) -> Option<&'static mut Meta> {
        let &meta = self.metas.get(&value.0)?;
        // SAFETY: entries are freed only after leaving the map (deliver / teardown).
        let meta = unsafe { &mut *meta };
        (unsafe { abi::lithrt_weak_native_get(self.iso, meta.id) } == value).then_some(meta)
    }
    /// The side-table entry of `value`, made on first use; `None` for a value that cannot carry one (not an object).
    pub(super) fn meta_or_insert(&mut self, value: abi::Value) -> Option<&'static mut Meta> {
        if let Some(meta) = self.meta(value) {
            return Some(meta);
        }
        if !unsafe { abi::lithrt_weak_is_key(self.iso, value) } {
            return None;
        }
        let meta = Box::into_raw(Box::new(Meta {
            addr: value.0,
            id: 0,
            delivery: std::ptr::null_mut(),
            proto: abi::VAL_HOLE,
            accessors: Vec::new(),
            attributes: HashMap::new(),
            sealed: false,
            wrap: None,
            tag: None,
            error: false,
        }));
        let delivery = Box::into_raw(Box::new(Delivery::Meta(meta)));
        let id = unsafe { abi::lithrt_weak_native_add(self.iso, value, delivery as usize, true) };
        if id == 0 {
            unsafe {
                drop(Box::from_raw(delivery));
                drop(Box::from_raw(meta));
            }
            return None;
        }
        // SAFETY: just allocated. A stale entry at the same address stays owned by its own pending record.
        let entry = unsafe { &mut *meta };
        entry.id = id;
        entry.delivery = delivery;
        self.metas.insert(value.0, meta);
        Some(entry)
    }
    /// A native finalizer record: `fin` runs (at a safe point) once `value` is freed, or at exit step 5.
    pub(super) fn add_finalizer(&mut self, value: abi::Value, fin: Finalizer) -> Option<u64> {
        let env = fin.env;
        let delivery = Box::into_raw(Box::new(Delivery::Finalize(fin, 0)));
        let id = unsafe { abi::lithrt_weak_native_add(self.iso, value, delivery as usize, true) };
        if id == 0 {
            drop(unsafe { Box::from_raw(delivery) });
            return None;
        }
        if let Delivery::Finalize(_, slot) = unsafe { &mut *delivery } {
            *slot = id;
        }
        env.s().finalizers.insert(id, delivery);
        Some(id)
    }
    /// The global surrogate (see `global`).
    pub(super) fn global(&mut self) -> Option<abi::Value> {
        if self.global == abi::VAL_HOLE {
            self.global = unsafe { super::rt::record(self.iso) }?;
        }
        Some(self.global)
    }
}

unsafe fn release_meta(iso: *mut abi::Isolate, meta: &Meta) {
    if meta.proto != abi::VAL_HOLE {
        abi::lithrt_gc_release(iso, meta.proto);
    }
    for accessor in &meta.accessors {
        abi::lithrt_gc_release(iso, accessor.getter);
        abi::lithrt_gc_release(iso, accessor.setter);
    }
}

/// Moves what the collector queued into the environments' pending queues.
unsafe fn route(state: *mut IsolateNapi) {
    let iso = (*state).iso;
    loop {
        let data = abi::lithrt_weak_native_take(iso);
        if data == 0 {
            break;
        }
        deliver(state, *Box::from_raw(data as *mut Delivery));
    }
    let sink = &(*state).sink;
    let ready = std::mem::take(&mut sink.0.lock().ready);
    for fin in ready {
        let env = fin.env;
        env.s().pending.push_back(fin);
    }
}
unsafe fn deliver(state: *mut IsolateNapi, delivery: Delivery) {
    match delivery {
        Delivery::Meta(meta) => {
            if (*state).metas.get(&(*meta).addr) == Some(&meta) {
                (*state).metas.remove(&(*meta).addr);
            }
            let mut meta = Box::from_raw(meta);
            if let Some(fin) = meta.wrap.take() {
                let env = fin.env;
        env.s().pending.push_back(fin);
            }
            release_meta((*state).iso, &meta);
        }
        Delivery::Finalize(fin, id) => {
            fin.env.s().finalizers.remove(&id);
            let env = fin.env;
        env.s().pending.push_back(fin);
        }
    }
}

unsafe extern "C" fn after_collection(hook: *mut abi::NapiHook) {
    drain(hook.cast());
}

/// Route once so a callback that queues its successor cannot prolong this drain.
pub(super) unsafe fn drain(state: *mut IsolateNapi) {
    if (*state).draining {
        return;
    }
    (*state).draining = true;
    route(state);
    loop {
        let next = (*state).envs.iter().find_map(|&env| (*env).pending.pop_front());
        match next {
            Some(fin) => fin.run(),
            None => break,
        }
    }
    (*state).draining = false;
}

/// Exit step 5 for `env`: what is due, then every finalizer `env` still owns (live native records, wraps, external
/// buffers) as Node's env teardown does, then the instance data's.
pub(super) unsafe fn finalize_all(env: E) {
    let state = env.s().state;
    let iso = (*state).iso;
    loop {
        drain(state);
        let mut due = Vec::new();
        for (id, delivery) in std::mem::take(&mut env.s().finalizers) {
            abi::lithrt_weak_native_remove(iso, id);
            if let Delivery::Finalize(fin, _) = *Box::from_raw(delivery) {
                due.push(fin);
            }
        }
        for &meta in (*state).metas.values() {
            if (*meta).wrap.as_ref().is_some_and(|fin| fin.env == env) {
                due.extend((*meta).wrap.take());
            }
        }
        due.extend((*state).sink.take_live(env));
        if due.is_empty() && env.s().pending.is_empty() {
            break;
        }
        for fin in due {
            fin.run();
        }
    }
    if let Some((data, mut fin)) = env.s().instance.take() {
        fin.data = data;
        fin.run();
        drain(state);
    }
}

unsafe extern "C" fn teardown(iso: *mut abi::Isolate, hook: *mut abi::NapiHook) {
    let state = hook.cast::<IsolateNapi>();
    while let Some(&env) = (*state).envs.last() {
        super::lifecycle::exit(E(env));
        (*state).envs.pop();
        (*state).addons.retain(|_, &mut e| e != env);
        drop(Box::from_raw(env));
    }
    // What the last releases queued belongs to no environment any more.
    loop {
        let data = abi::lithrt_weak_native_take(iso);
        if data == 0 {
            break;
        }
        if let Delivery::Meta(meta) = *Box::from_raw(data as *mut Delivery) {
            if (*state).metas.get(&(*meta).addr) == Some(&meta) {
                (*state).metas.remove(&(*meta).addr);
            }
            release_meta(iso, &Box::from_raw(meta));
        }
    }
    for (_, meta) in std::mem::take(&mut (*state).metas) {
        abi::lithrt_weak_native_remove(iso, (*meta).id);
        drop(Box::from_raw((*meta).delivery));
        let meta = Box::from_raw(meta);
        release_meta(iso, &meta);
    }
    for value in [(*state).global, (*state).object_proto] {
        if value != abi::VAL_HOLE {
            abi::lithrt_gc_release(iso, value);
        }
    }
    {
        let sink = &(*state).sink;
        let mut sink = sink.0.lock();
        sink.open = false;
        sink.live.clear();
        sink.ready.clear();
    }
    drop(Box::from_raw(state));
}

/// Runs the finalizers that are due in `iso` (the embedder's safe point; also run when the outermost addon callback
/// returns and at exit).
///
/// # Safety
/// `iso` is the isolate entered on this thread and no Node-API call is on the stack.
pub unsafe fn run_finalizers(iso: *mut abi::Isolate) {
    let hook = abi::lithrt_isolate_napi(iso);
    if !hook.is_null() {
        drain(hook.cast());
    }
}
