//! Loading an addon: both registration protocols, API version negotiation, and one environment per
//! (isolate, canonical addon path).
//!
//! The process caches each OS library handle and never `dlclose`s it (a constructor registration happens only on the
//! first `dlopen`, so the cache keeps what it registered). Each isolate gets its own environment and exports per path;
//! loading the same path again in that isolate returns the same addon.
use super::{
    env::{put, NapiEnv, E},
    rt, state,
    types::*,
};
use lith_abi as abi;
use parking_lot::Mutex;
use std::{
    cell::Cell,
    collections::HashMap,
    ffi::CString,
    path::{Path, PathBuf},
};

#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
#[cfg(windows)]
use super::windows::open as open_library;
use libloading::Library;

thread_local! {
    /// The record a constructor passed to `napi_module_register` during this thread's OS library load.
    static REGISTERED: Cell<*mut napi_module> = const { Cell::new(std::ptr::null_mut()) };
}

type Init = unsafe extern "C" fn(napi_env, napi_value) -> napi_value;

struct Registration {
    // the process owns this reference, even if init throws. Isolate teardown can
    // still call the DLL's cleanup hooks and finalizers, and another isolate may reuse init.
    _library: Library,
    entry: Entry,
}
#[derive(Clone, Copy)]
enum Entry {
    Exported { init: Init, version: i32 },
    Constructor { module: usize },
}
static LIBRARIES: Mutex<Option<HashMap<PathBuf, Registration>>> = Mutex::new(None);

/// Why an addon did not load.
#[derive(Debug)]
pub enum LoadError {
    /// A load failure with Node's error code (`ERR_DLOPEN_FAILED`, `ERR_NAPI_UNSUPPORTED_MODULE_VERSION`).
    Failed { code: &'static str, message: String },
    /// The module's init threw `value` (one count, the caller's); `message` describes it.
    Exception { value: abi::Value, message: String },
}
impl std::fmt::Display for LoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed { code, message } => write!(f, "{code}: {message}"),
            Self::Exception { message, .. } => write!(f, "the addon's init threw: {message}"),
        }
    }
}
fn failed(code: &'static str, message: String) -> LoadError {
    LoadError::Failed { code, message }
}

/// A loaded addon: its environment and exports, valid until the isolate exits.
#[derive(Clone, Copy)]
pub struct Addon {
    env: *mut NapiEnv,
}
impl Addon {
    pub fn env(&self) -> napi_env {
        self.env
    }
    /// The module's exports (owned by the environment).
    pub fn exports(&self) -> abi::Value {
        unsafe { (*self.env).exports }
    }
    /// The exports in a handle of the environment's current handle scope.
    ///
    /// # Safety
    /// The isolate is entered on this thread.
    pub unsafe fn exports_handle(&self) -> napi_value {
        E(self.env).push((*self.env).exports)
    }
    /// The API version the module registered with.
    pub fn api_version(&self) -> i32 {
        unsafe { (*self.env).api_version }
    }
}

#[cfg(unix)]
unsafe fn open_library(path: &Path) -> Result<Library, libloading::Error> {
    // No explicit scope here: addons rely on the platform default.
    libloading::os::unix::Library::open(Some(path), libc::RTLD_LAZY).map(Into::into)
}

unsafe fn open(path: &Path) -> Result<(Init, i32), LoadError> {
    let mut libraries = LIBRARIES.lock();
    let libraries = libraries.get_or_insert_with(HashMap::new);
    if let Some(registration) = libraries.get(path) {
        return registration.entry.resolve(path);
    }
    REGISTERED.set(std::ptr::null_mut());
    let library = open_library(path);
    let constructor = REGISTERED.replace(std::ptr::null_mut());
    let library = library.map_err(|message| failed("ERR_DLOPEN_FAILED", message.to_string()))?;
    let entry = if !constructor.is_null() {
        Entry::Constructor { module: constructor as usize }
    } else {
        let init = library.get::<Option<Init>>(b"napi_register_module_v1\0")
            .ok().and_then(|s| *s).ok_or_else(|| missing(path))?;
        let version = library.get::<Option<napi_module_get_api_version>>(b"node_api_module_get_api_version_v1\0")
            .ok().and_then(|s| *s)
            // Unix symbol resolution can find the host's own version function.
            .filter(|f| !std::ptr::fn_addr_eq(*f, node_api_module_get_api_version_v1 as napi_module_get_api_version))
            .map_or(NAPI_DEFAULT_VERSION, |f| f());
        Entry::Exported { init, version }
    };
    let result = entry.resolve(path);
    // Unix keeps even invalid constructor records: dlopen won't run their constructors twice.
    // Windows can release an invalid DLL before any environment has called into it.
    if cfg!(unix) || result.is_ok() {
        libraries.insert(path.to_path_buf(), Registration { _library: library, entry });
    }
    result
}

fn missing(path: &Path) -> LoadError {
    failed("ERR_DLOPEN_FAILED", format!("Module did not self-register: '{}'.", path.display()))
}

impl Entry {
    unsafe fn resolve(self, path: &Path) -> Result<(Init, i32), LoadError> {
        match self {
            Self::Exported { init, version } => {
                // NAPI_VERSION_EXPERIMENTAL (INT_MAX) loads, as in Node
                if !(1..=NAPI_VERSION).contains(&version) && version != i32::MAX {
                    return Err(failed(
                        "ERR_DLOPEN_FAILED",
                        format!("{} requires Node-API version {version}, but lith supports versions 1 to {NAPI_VERSION}", path.display()),
                    ));
                }
                Ok((init, version))
            }
            Self::Constructor { module } => {
                let module = &*(module as *const napi_module);
                if module.nm_version != NAPI_MODULE_VERSION {
                    return Err(failed(
                        "ERR_NAPI_UNSUPPORTED_MODULE_VERSION",
                        format!("{} registered module version {} (a Node-API module has {NAPI_MODULE_VERSION})", path.display(), module.nm_version),
                    ));
                }
                Ok((module.nm_register_func.ok_or_else(|| missing(path))?, NAPI_DEFAULT_VERSION))
            }
        }
    }
}

/// `file://` URL of `path` (Node's `url.pathToFileURL` spelling).
fn file_url(path: &Path) -> CString {
    let mut url = String::from("file://");
    #[cfg(unix)]
    let bytes = path.as_os_str().as_bytes();
    #[cfg(windows)]
    let normalized = super::windows::url_path(path, &mut url);
    #[cfg(windows)]
    let bytes = normalized.as_bytes();
    for &b in bytes {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => url.push(b as char),
            _ => url.push_str(&format!("%{b:02X}")),
        }
    }
    CString::new(url).expect("percent-encoded")
}

/// Loads (once per isolate) the addon at `path` into `iso`.
///
/// # Safety
/// `iso` is the isolate entered on this thread.
pub unsafe fn load(iso: *mut abi::Isolate, path: &Path) -> Result<Addon, LoadError> {
    let canonical = std::fs::canonicalize(path).map_err(|e| failed("ERR_DLOPEN_FAILED", format!("{}: {e}", path.display())))?;
    let state = state::of(iso);
    if let Some(&env) = (*state).addons.get(&canonical) {
        return Ok(Addon { env });
    }
    // A JS callback invoked by an addon may call dlopen again. A cache
    // hit is safe, but never register a new environment inside an active
    // callback (including a recursive request for the initializing module).
    if (*state).depth != 0 {
        return Err(failed("ERR_DLOPEN_FAILED", "Cannot register an addon during a Node-API callback".into()));
    }
    let (init, version) = open(&canonical)?;
    let exports = rt::record(iso).ok_or_else(|| failed("ERR_DLOPEN_FAILED", "out of memory".into()))?;
    let mut env_box = NapiEnv::new(iso, state, version, file_url(&canonical));
    env_box.exports = exports;
    let env = Box::into_raw(env_box);
    (*state).envs.push(env);
    let e = E(env);
    let returned = e.enter(|| {
        let handle = e.push(exports);
        let result = init(env, handle);
        let value = if result.is_null() { abi::VAL_UNDEFINED } else { e.value(result).unwrap_or(abi::VAL_UNDEFINED) };
        abi::lithrt_gc_retain(value);
        value
    });
    if let Some(exception) = e.take_exception() {
        abi::lithrt_gc_release(iso, returned);
        let message = super::error::describe(e, exception);
        return Err(LoadError::Exception { value: exception, message });
    }
    if returned != abi::VAL_UNDEFINED && returned != exports {
        (*env).exports = returned;
        abi::lithrt_gc_release(iso, exports);
    } else {
        abi::lithrt_gc_release(iso, returned);
    }
    (*state).addons.insert(canonical, env);
    Ok(Addon { env })
}

/// A constructor registration (legacy `NAPI_MODULE`): kept for the library load that runs it.
#[no_mangle]
pub unsafe extern "C" fn napi_module_register(module: *mut napi_module) {
    REGISTERED.set(module);
}
/// The host's own answer to the version hook (modules export theirs).
#[no_mangle]
pub unsafe extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    NAPI_VERSION
}

napi! {
    fn node_api_get_module_file_name(env, result: *mut *const c_char) {
        put(result, env.s().file_url.as_ptr())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn canonical_module_urls() {
        for (path, expected) in [
            (r"\\?\C:\插件\a b#.node", "file:///C:/%E6%8F%92%E4%BB%B6/a%20b%23.node"),
            (r"\\?\UNC\host\share\a%.node", "file://host/share/a%25.node"),
        ] {
            assert_eq!(file_url(Path::new(path)).to_str().unwrap(), expected);
        }
    }

    #[test]
    fn native_node_registration() {
        use std::{fs, process::Command};
        // Build a real cdylib without any dependency on the host's export table. Run the
        // successful load in a child so Windows releases the cached image before removal.
        const CHILD: &str = "LITH_TEST_NAPI_ADDON_DIR";
        if let Some(dir) = std::env::var_os(CHILD) {
            let dir = PathBuf::from(dir);
            let path = fs::canonicalize(dir.join("插件 #.node")).unwrap();
            let (init, version) = unsafe { open(&path) }.unwrap();
            assert_eq!(version, 7);
            let exports = std::ptr::dangling_mut();
            assert_eq!(unsafe { init(std::ptr::null_mut(), exports) }, exports);
            let (again, _) = unsafe { open(&path) }.unwrap();
            assert!(std::ptr::fn_addr_eq(again, init));
            fs::write(dir.join("loaded"), []).unwrap();
            return;
        }
        let dir = std::env::temp_dir().join(format!("lith-addon-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("addon.rs");
        fs::write(&source, r#"
            #[no_mangle]
            pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
                if cfg!(future) { VERSION } else { 7 }
            }
            #[no_mangle]
            pub extern "C" fn napi_register_module_v1(_: *mut (), exports: *mut ()) -> *mut () { exports }
        "#.replace("VERSION", &(NAPI_VERSION + 1).to_string())).unwrap();
        for (name, cfg) in [("future.node", "future"), ("插件 #.node", "current")] {
            // Some linker wrappers cannot quote Unicode object names. Rename the finished image.
            let path = dir.join(format!("{cfg}{}", std::env::consts::DLL_SUFFIX));
            assert!(Command::new("rustc").args(["--crate-type=cdylib", "--cfg", cfg])
                .arg(&source).arg("-o").arg(&path).status().unwrap().success());
            fs::rename(path, dir.join(name)).unwrap();
        }
        let future = fs::canonicalize(dir.join("future.node")).unwrap();
        assert!(matches!(unsafe { open(&future) }, Err(LoadError::Failed { code: "ERR_DLOPEN_FAILED", message })
            if message.contains(&format!("requires Node-API version {}", NAPI_VERSION + 1))));
        fs::remove_file(future).unwrap(); // A leaked LoadLibrary reference prevents this on Windows.
        let result = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "napi::load::tests::native_node_registration"])
            .env(CHILD, &dir).status().unwrap();
        let loaded = dir.join("loaded").is_file();
        fs::remove_dir_all(dir).unwrap();
        assert!(result.success() && loaded);
    }
}
