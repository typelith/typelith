//! The TypeScript checker (tsrs) in the process of the compiler.
use std::sync::Arc;

use parking_lot::Mutex;
use tsrs_api::{Handler, Response, Session, SessionOptions};
use tsrs_core::json;
use tsrs_vfs::{FS, bundled, osvfs};

lith::native_module!(name = "checker", owner = "@typelith/compiler");
// `lith:native:compiler` is in the same archive
use lith_compiler_native as _;

// An example is no program of ours: it runs without the feature.
#[cfg(feature = "program")]
#[global_allocator]
static ALLOCATOR: lith::runtime::RuntimeAllocator = lith::runtime::RuntimeAllocator;

mod config;
mod graph;
mod macro_files;
mod native;
mod wire;
// A handle of the front end is 32 bits (native.rs).
const _: () = assert!(tsrs_core::COMPRESSED_PTRS, "tsrs has plain pointers on this target");

#[path = "flags.gen.rs"]
pub mod flags;

// An example prints the values for the generator, so it has to compile when they are wrong.
#[cfg(feature = "program")]
const _: () = {
    let mut i = 0;
    while i < flags::ROWS.len() {
        assert!(flags::ROWS[i].1 == flags::ROWS[i].2, "tsrs has other constants: run node tools/gen.mjs --only checker");
        i += 1;
    }
};

/// A session answers the snapshot requests of the TypeScript API and Typelith's own for the configuration and the graph.
pub struct Checker {
    pub(crate) session: Arc<Session>,
    pub(crate) fs: Arc<dyn FS>,
    cwd: String,
    pub(crate) pool: Mutex<native::Pool>,
}

impl Checker {
    /// `macro_program`: the program is made of macros, and gets the code of macro files (macro_files.rs).
    pub fn new(cwd: &str, macro_program: bool) -> Checker {
        let fs: Arc<dyn FS> = Arc::new(macro_files::MacroFiles { fs: Arc::new(bundled::wrap_fs(osvfs::fs())), with_code: macro_program });
        let session = Session::new(SessionOptions::new(cwd.into(), bundled::lib_path(), fs.clone(), false));
        Checker { session, fs, cwd: cwd.into(), pool: Mutex::default() }
    }

    pub fn request(&self, method: &str, params: &str) -> Result<String, String> {
        let own = |f: &dyn Fn(&json::Value) -> Result<json::Value, String>| json::marshal(&f(&json::unmarshal(params)?)?);
        match method {
            "lithConfig" => own(&|p| Ok(config::project_config(&*self.fs, &self.cwd, p))),
            "lithModuleGraph" => own(&|p| self.graph(p)),
            "release" => self.release(params, wire::number(&json::unmarshal(params)?, "snapshot")? as u32),
            _ => self.forward(method, params),
        }
    }

    pub(crate) fn forward(&self, method: &str, params: &str) -> Result<String, String> {
        match self.session.handle_request(method, params.as_bytes()) {
            Ok(Response::Json(text)) => Ok(text),
            Ok(Response::Binary(_)) => Err(format!("{method} answered bytes")),
            Err(e) => Err(e.to_string()),
        }
    }
}
