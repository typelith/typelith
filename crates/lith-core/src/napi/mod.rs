//! The Node-API runtime, versions 1 to 10: 145 `napi_*` and 11 `node_api_*`
//! symbols of `node_api_v8.json` (rendered by tools/codegen/napi-gen.mjs into `symbols.rs` and the three linker export
//! lists under `exports/`), implemented over the `lithrt_*` entries.
//!
//! - load.rs: both registration protocols and version negotiation; one [`Addon`] environment per (isolate, path).
//! - env.rs: the environment, its 1-based handle stack and the pending exception.
//! - state.rs: per-isolate state, the object side table over the runtime's native weak records, the finalizer queues
//!   and safe points, and the isolate exit hook.
//! - lifecycle.rs: scopes, instance data, cleanup hooks and the 6-step environment exit.
//! - value.rs / object.rs / bytes.rs / function.rs / error.rs / wrap.rs / work.rs / tsfn.rs: one group of calls each.
//!
//! Only programs that use Node-API link this module (the `napi` feature; the program build adds it and
//! checks that other binaries export no `napi_*` symbol).
#![allow(non_upper_case_globals, clippy::missing_safety_doc, clippy::not_unsafe_ptr_arg_deref)]

/// Defines exported Node-API functions that take an environment: each runs [`env::call`] (null environment check,
/// panic barrier, last-error bookkeeping) around its body, which sees the environment as an [`env::E`].
macro_rules! napi {
    ($( $(#[$m:meta])* fn $name:ident($env:ident $(, $arg:ident: $ty:ty)* $(,)?) $body:block )*) => {$(
        $(#[$m])*
        #[no_mangle]
        #[allow(unused_variables)]
        pub unsafe extern "C" fn $name($env: $crate::napi::types::napi_env $(, $arg: $ty)*) -> $crate::napi::types::napi_status {
            $crate::napi::env::call($env, |$env| $body)
        }
    )*};
}

mod bytes;
mod env;
mod error;
mod function;
mod lifecycle;
mod load;
#[cfg(windows)]
mod windows;
mod object;
#[cfg_attr(test, allow(dead_code))] // only a loaded addon is projected
mod projection;
mod rt;
mod state;
mod symbols;
mod tsfn;
pub mod types;
mod value;
mod work;
mod wrap;

pub use bytes::*;
pub use env::NapiEnv;
pub use error::*;
pub use function::*;
pub use lifecycle::*;
pub use load::{load, Addon, LoadError};
pub use load::{napi_module_register, node_api_get_module_file_name, node_api_module_get_api_version_v1};
pub use object::*;
pub use state::run_finalizers;
pub use symbols::{LITH_NAPI_SYM_ANCHOR, NAPI_SYMBOL_COUNT, NAPI_SYMBOL_NAMES};
pub use tsfn::*;
pub use types::*;
pub use value::*;
pub use work::*;
pub use wrap::*;
