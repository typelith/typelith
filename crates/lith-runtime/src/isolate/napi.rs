//! The Node-API slot of an isolate. lith-core owns the
//! state behind the pointer. The runtime drains it between jobs and tears it down once before the heap is destroyed.
use super::*;

impl Isolate {
    pub(super) fn napi_teardown(&mut self) {
        let hook = core::mem::replace(&mut self.napi, ptr::null_mut());
        if hook.is_null() {
            return;
        }
        let iso: *mut Isolate = self;
        // SAFETY: the hook was installed by lith_isolate_set_napi on this (owner) thread and is called exactly once.
        unsafe {
            let entered = current().is_null() && enter(iso) == STATUS_OK;
            ((*hook).teardown)(iso.cast(), hook);
            if entered {
                leave(iso);
            }
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_napi(iso: *mut lith_abi::Isolate) -> *mut NapiHook {
    (*iso.cast::<Isolate>()).napi
}
const _: LithrtIsolateNapiFn = lithrt_isolate_napi;
/// Installs lith-core's Node-API state once; false when one is already installed.
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_set_napi(iso: *mut lith_abi::Isolate, hook: *mut NapiHook) -> bool {
    let iso = &mut *iso.cast::<Isolate>();
    if hook.is_null() || !iso.napi.is_null() {
        return false;
    }
    iso.napi = hook;
    true
}
const _: LithrtIsolateSetNapiFn = lithrt_isolate_set_napi;
