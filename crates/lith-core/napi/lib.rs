//! Separate codegen boundary inside core.a. No generic instantiated for an
//! ordinary kernel entry may cause extraction of a Node-API member.
#![cfg(any(unix, windows))]

use lith_core::{exec, kernel};

#[path = "../src/napi/mod.rs"]
pub mod napi;

#[cfg(test)]
use {lith_core_test_program as _, lith_runtime as _};

#[cfg(not(test))]
use lith::{Any, Error, Pinned, Result, Scope};

/// Only std creates the projection. The environment retains it across loads.
#[cfg(not(test))]
#[lith::export(package = "lith")]
fn napi_load(scope: &mut Scope<'_>, path: String, init: &Any) -> Result<Pinned<Any>> {
    // SAFETY: the synchronous entry runs on the entered isolate. The call
    // scope roots init and the environment owns the successful result.
    unsafe {
        kernel::napi_bridge::project(scope, init, |iso, factory| {
            let addon = match napi::load(iso, path.as_ref()) {
                Ok(addon) => addon,
                Err(napi::LoadError::Exception { value, .. }) => {
                    lith_abi::lithrt_isolate_set_exception(iso, value);
                    lith_abi::lithrt_gc_release(iso, value);
                    return Err(Error::Status(lith_abi::STATUS_EXCEPTION));
                }
                Err(napi::LoadError::Failed { code, message }) => return Err(load_failure(code, message)),
            };
            addon.binding(factory).map_err(Error::Status)
        })
    }
}

fn load_failure(code: &'static str, message: String) -> kernel::Error {
    kernel::SysError::new(code, "dlopen", message).into()
}

#[test]
fn addon_failure_preserves_code() {
    for code in ["ERR_DLOPEN_FAILED", "ERR_NAPI_UNSUPPORTED_MODULE_VERSION"] {
        assert!(matches!(load_failure(code, "detail".into()), kernel::Error::System(e)
            if e.code == code && e.message == "detail"));
    }
}
