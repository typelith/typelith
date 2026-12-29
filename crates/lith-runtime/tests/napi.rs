//! The Node-API runtime against real addons: napi-rs v2,
//! napi-rs v3 and neon 1 cdylibs (built from lith-core/tests/napi-addons with their own lockfile) and a C addon built
//! against Node's own headers in each registration variant (lith-core/tests/napi-addons/c/addon.c). The addons resolve
//! `napi_*` against this executable (build.rs exports the generated list with `--dynamic-list`).
//!
//! Every test copies the libraries it loads to its own path, so process-wide state of an addon (its statics, the
//! loader's per-path registration cache) never crosses tests that run in parallel.
#![cfg(target_os = "linux")]
use core::{ffi::c_void, ptr};
use lith_core_napi::napi::*;
use lith_core_test_program as _;
use lith_runtime::{
    gc::{
        collect::{collect_with_roots, Strength},
        roots::Roots,
        trace::CompiledTrace,
    },
    isolate::{current, scheduling::Session},
    scheduler::run::Host,
};
use parking_lot::Mutex;
use std::{
    ffi::CString,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicUsize, Ordering},
        OnceLock,
    },
    time::{Duration, Instant},
};

static COPY: AtomicUsize = AtomicUsize::new(0);

fn tmp() -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
}
fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// The three Rust addons, built once per test run (`--locked`: their lockfile is checked in).
fn rust_addons() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let target = tmp().join("napi-addons");
        let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
        let status = Command::new(cargo)
            .args(["build", "--locked", "--release", "--manifest-path"])
            .arg(manifest().join("../lith-core/tests/napi-addons/Cargo.toml"))
            .env("CARGO_TARGET_DIR", &target)
            .env_remove("RUSTFLAGS")
            .env_remove("CARGO_ENCODED_RUSTFLAGS")
            .status()
            .expect("running cargo for the test addons");
        assert!(status.success(), "building lith-core/tests/napi-addons failed");
        target.join("release")
    })
}

/// Node's headers next to the `node` on PATH (the pinned Node 26 of the toolchain).
fn node_include() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let out = Command::new("node")
            .args(["-p", "require('path').resolve(process.execPath, '../../include/node')"])
            .output()
            .expect("tests/napi.rs needs `node` on PATH for Node's node_api.h");
        let dir = PathBuf::from(String::from_utf8(out.stdout).unwrap().trim());
        assert!(dir.join("node_api.h").is_file(), "no node_api.h in {}", dir.display());
        dir
    })
}

fn fresh(stem: &str) -> PathBuf {
    // the process a_slow_cleanup_names_its_addon starts numbers its files from 0 too
    let dir = tmp().join(if std::env::var_os("LITH_TEST_CLEANUP_MS").is_some() { "napi-copies-child" } else { "napi-copies" });
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(format!("{}-{stem}.so", COPY.fetch_add(1, Ordering::SeqCst)))
}

/// A private copy of a Rust addon (`napi2`, `napi3`, `neon1`).
fn rust_addon(name: &str) -> PathBuf {
    let from = rust_addons().join(format!("lib{name}_addon.so"));
    let to = fresh(name);
    std::fs::copy(&from, &to).unwrap_or_else(|e| panic!("copying {}: {e}", from.display()));
    to
}

/// The C addon compiled in one registration variant (`MODERN`, `LEGACY`, `BADVER`, `FUTURE`, `NONE`).
fn c_addon(variant: &str) -> PathBuf {
    let to = fresh(&format!("c-{}", variant.to_lowercase()));
    let cc = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    let status = Command::new(cc)
        .args(["-shared", "-fPIC", "-pthread", "-O1", "-Wall"])
        .arg(format!("-DADDON_{variant}"))
        .arg("-I")
        .arg(node_include())
        .arg(manifest().join("../lith-core/tests/napi-addons/c/addon.c"))
        .arg("-o")
        .arg(&to)
        .status()
        .expect("running the C compiler for the test addon");
    assert!(status.success(), "compiling addon.c ({variant}) failed");
    to
}

/// A fresh isolate entered on this thread for the test's lifetime.
struct Iso {
    session: Option<Session>,
}
impl Iso {
    fn new() -> Self {
        Self { session: Some(Session::new(0, Vec::new()).unwrap()) }
    }
    fn raw(&self) -> *mut lith_abi::Isolate {
        current().cast()
    }
    fn load(&self, path: &Path) -> Addon {
        unsafe { load(self.raw(), path) }.unwrap_or_else(|e| panic!("loading {}: {e}", path.display()))
    }
    fn load_err(&self, path: &Path) -> (&'static str, String) {
        match unsafe { load(self.raw(), path) } {
            Ok(_) => panic!("{} loaded", path.display()),
            Err(LoadError::Failed { code, message }) => (code, message),
            Err(e @ LoadError::Exception { .. }) => panic!("{}: {e}", path.display()),
        }
    }
    /// A full collection with an empty stack snapshot (every live value here sits in a counted handle), then the
    /// finalizer safe point.
    fn gc(&self) {
        unsafe {
            let heap = &mut (*current()).heap;
            let trace = CompiledTrace::new(heap);
            collect_with_roots(heap, &trace, Strength::Full, Roots::default());
            run_finalizers(self.raw());
        }
    }
    /// Runs the event loop until `done` holds.
    fn pump(&mut self, mut done: impl FnMut() -> bool) {
        let session = self.session.as_mut().unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(Instant::now() < deadline, "event loop did not deliver in 30s");
            session.controls();
            let now = session.now().unwrap();
            if session.macrotask(now).is_none() {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
    }
    /// Destroys the isolate: every environment exits.
    fn exit(mut self) {
        drop(self.session.take());
    }
}

fn ok(status: napi_status) {
    assert_eq!(status, napi_ok, "Node-API call failed");
}

struct Js {
    env: napi_env,
}
impl Js {
    fn of(addon: &Addon) -> Self {
        Self { env: addon.env() }
    }
    fn exports(&self, addon: &Addon) -> napi_value {
        unsafe { addon.exports_handle() }
    }
    fn get(&self, object: napi_value, name: &str) -> napi_value {
        let name = CString::new(name).unwrap();
        let mut out = ptr::null_mut();
        ok(unsafe { napi_get_named_property(self.env, object, name.as_ptr(), &mut out) });
        out
    }
    fn number(&self, n: f64) -> napi_value {
        let mut out = ptr::null_mut();
        ok(unsafe { napi_create_double(self.env, n, &mut out) });
        out
    }
    fn string(&self, s: &str) -> napi_value {
        let mut out = ptr::null_mut();
        ok(unsafe { napi_create_string_utf8(self.env, s.as_ptr().cast(), s.len(), &mut out) });
        out
    }
    fn bool(&self, b: bool) -> napi_value {
        let mut out = ptr::null_mut();
        ok(unsafe { napi_get_boolean(self.env, b, &mut out) });
        out
    }
    fn undefined(&self) -> napi_value {
        let mut out = ptr::null_mut();
        ok(unsafe { napi_get_undefined(self.env, &mut out) });
        out
    }
    fn to_f64(&self, v: napi_value) -> f64 {
        let mut out = 0.0;
        ok(unsafe { napi_get_value_double(self.env, v, &mut out) });
        out
    }
    fn to_string(&self, v: napi_value) -> String {
        let mut len = 0;
        ok(unsafe { napi_get_value_string_utf8(self.env, v, ptr::null_mut(), 0, &mut len) });
        let mut buf = vec![0u8; len + 1];
        ok(unsafe { napi_get_value_string_utf8(self.env, v, buf.as_mut_ptr().cast(), buf.len(), &mut len) });
        buf.truncate(len);
        String::from_utf8(buf).unwrap()
    }
    fn type_of(&self, v: napi_value) -> napi_valuetype {
        let mut out = 0;
        ok(unsafe { napi_typeof(self.env, v, &mut out) });
        out
    }
    /// Calls `f` with an undefined receiver; Err is the exception it threw.
    fn try_call(&self, f: napi_value, args: &[napi_value]) -> Result<napi_value, napi_value> {
        let mut out = ptr::null_mut();
        let status = unsafe { napi_call_function(self.env, self.undefined(), f, args.len(), args.as_ptr(), &mut out) };
        if status == napi_pending_exception {
            let mut exception = ptr::null_mut();
            ok(unsafe { napi_get_and_clear_last_exception(self.env, &mut exception) });
            return Err(exception);
        }
        ok(status);
        Ok(out)
    }
    fn call(&self, f: napi_value, args: &[napi_value]) -> napi_value {
        self.try_call(f, args).unwrap_or_else(|e| panic!("call threw: {}", self.describe(e)))
    }
    fn method(&self, object: napi_value, name: &str, args: &[napi_value]) -> napi_value {
        let f = self.get(object, name);
        assert_eq!(self.type_of(f), napi_function, "{name} is not a function");
        self.call(f, args)
    }
    fn method_this(&self, this: napi_value, name: &str, args: &[napi_value]) -> napi_value {
        let f = self.get(this, name);
        let mut out = ptr::null_mut();
        ok(unsafe { napi_call_function(self.env, this, f, args.len(), args.as_ptr(), &mut out) });
        out
    }
    fn new_instance(&self, ctor: napi_value, args: &[napi_value]) -> napi_value {
        let mut out = ptr::null_mut();
        ok(unsafe { napi_new_instance(self.env, ctor, args.len(), args.as_ptr(), &mut out) });
        out
    }
    fn describe(&self, error: napi_value) -> String {
        if self.type_of(error) != napi_object {
            return format!("non-object exception of type {}", self.type_of(error));
        }
        let message = self.get(error, "message");
        if self.type_of(message) == napi_string {
            self.to_string(message)
        } else {
            "an error without a message".into()
        }
    }
    /// A host function that records the numbers it is called with.
    fn recorder(&self, sink: &'static Mutex<Vec<f64>>) -> napi_value {
        unsafe extern "C" fn record(env: napi_env, info: napi_callback_info) -> napi_value {
            let mut argc = 1;
            let mut argv = [ptr::null_mut(); 1];
            let mut data = ptr::null_mut::<c_void>();
            ok(napi_get_cb_info(env, info, &mut argc, argv.as_mut_ptr(), ptr::null_mut(), &mut data));
            let mut n = f64::NAN;
            if argc > 0 {
                ok(napi_get_value_double(env, argv[0], &mut n));
            }
            (*data.cast::<Mutex<Vec<f64>>>()).lock().push(n);
            ptr::null_mut()
        }
        let mut out = ptr::null_mut();
        let data = ptr::from_ref(sink).cast_mut().cast();
        ok(unsafe { napi_create_function(self.env, c"record".as_ptr(), NAPI_AUTO_LENGTH, Some(record), data, &mut out) });
        out
    }
}

fn leak_sink() -> &'static Mutex<Vec<f64>> {
    Box::leak(Box::new(Mutex::new(Vec::new())))
}

#[test]
fn the_export_table_has_every_symbol_once() {
    assert_eq!(NAPI_SYMBOL_COUNT, 156);
    assert_eq!(NAPI_SYMBOL_NAMES.iter().filter(|n| n.starts_with("napi_")).count(), 145);
    assert_eq!(NAPI_SYMBOL_NAMES.iter().filter(|n| n.starts_with("node_api_")).count(), 11);
    let mut names = NAPI_SYMBOL_NAMES.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), NAPI_SYMBOL_COUNT);
    let mut addresses: Vec<usize> = LITH_NAPI_SYM_ANCHOR.iter().map(|a| a.0 as usize).collect();
    assert!(addresses.iter().all(|&a| a != 0));
    addresses.sort_unstable();
    addresses.dedup();
    assert_eq!(addresses.len(), NAPI_SYMBOL_COUNT, "two symbols share one function");
}

#[test]
fn named_reads_allocate_at_most_one_managed_key_each() {
    use lith_runtime::isolate::current_allocated_bytes;
    let iso = Iso::new();
    let js = Js::of(&iso.load(&c_addon("MODERN")));
    unsafe {
        let mut object = ptr::null_mut();
        ok(napi_create_object(js.env, &mut object));
        ok(napi_set_named_property(js.env, object, c"status".as_ptr(), js.number(42.0)));
        let start = current_allocated_bytes().unwrap();
        js.string("status");
        let before = current_allocated_bytes().unwrap();
        let one_key = before - start;
        assert!(one_key > 0);
        for _ in 0..100 {
            assert_eq!(js.to_f64(js.get(object, "status")), 42.0);
        }
        assert!(current_allocated_bytes().unwrap() - before <= 100 * one_key);
    }
}

#[test]
fn dense_array_descriptors_keep_their_values_and_attributes() {
    let iso = Iso::new();
    let js = Js::of(&iso.load(&c_addon("MODERN")));
    unsafe {
        let mut array = ptr::null_mut();
        ok(napi_create_array_with_length(js.env, 10_000, &mut array));
        for i in 0..10_000 {
            let d = napi_property_descriptor {
                utf8name: ptr::null(), name: js.string(&i.to_string()), method: None, getter: None, setter: None,
                value: js.number(i as f64), attributes: napi_enumerable | napi_writable, data: ptr::null_mut(),
            };
            ok(napi_define_properties(js.env, array, 1, &d));
        }
        for i in 0..10_000 {
            let mut deleted = false;
            ok(napi_delete_element(js.env, array, i, &mut deleted));
            assert!(!deleted);
            let mut value = ptr::null_mut();
            ok(napi_get_element(js.env, array, i, &mut value));
            assert_eq!(js.to_f64(value), f64::from(i));
        }
    }
}

#[test]
fn both_registration_protocols_and_version_negotiation() {
    let iso = Iso::new();
    // Exported initializer with the version hook (NAPI_MODULE of Node 26's headers).
    let modern_path = c_addon("MODERN");
    let modern = iso.load(&modern_path);
    assert_eq!(modern.api_version(), 6);
    // The legacy constructor protocol: napi_module_register during dlopen, no version hook (default 8).
    let legacy = iso.load(&c_addon("LEGACY"));
    assert_eq!(legacy.api_version(), 8);
    for addon in [modern, legacy] {
        let js = Js::of(&addon);
        let exports = js.exports(&addon);
        assert_eq!(js.to_f64(js.method(exports, "version", &[])), 10.0);
    }
    // The same path again is the same environment; node_api_get_module_file_name is its file URL.
    let again = iso.load(&modern_path);
    assert_eq!(again.env(), modern.env());
    let js = Js::of(&modern);
    let name = js.to_string(js.method(js.exports(&modern), "fileName", &[]));
    let canonical = std::fs::canonicalize(&modern_path).unwrap();
    assert_eq!(name, format!("file://{}", canonical.display()));

    // Rejections, with Node's error codes.
    // NAPI_VERSION_EXPERIMENTAL loads, as in Node.
    assert_eq!(iso.load(&c_addon("EXPERIMENTAL")).api_version(), i32::MAX);

    let (code, message) = iso.load_err(&c_addon("BADVER"));
    assert_eq!(code, "ERR_NAPI_UNSUPPORTED_MODULE_VERSION", "{message}");
    let (code, message) = iso.load_err(&c_addon("FUTURE"));
    assert_eq!(code, "ERR_DLOPEN_FAILED");
    assert!(message.contains("requires Node-API version 11"), "{message}");
    let (code, message) = iso.load_err(&c_addon("NONE"));
    assert_eq!(code, "ERR_DLOPEN_FAILED");
    assert!(message.contains("did not self-register"), "{message}");
    let (code, _) = iso.load_err(&tmp().join("no-such-addon.so"));
    assert_eq!(code, "ERR_DLOPEN_FAILED");

    // The Rust frameworks register through the exported initializer.
    for name in ["napi2", "napi3", "neon1"] {
        let addon = iso.load(&rust_addon(name));
        assert!((1..=8).contains(&addon.api_version()), "{name}: version {}", addon.api_version());
    }
    iso.exit();
}

#[test]
fn rust_addons_call_convert_and_throw() {
    let iso = Iso::new();
    for (name, greeting) in [("napi2", "hello, "), ("napi3", "hi, ")] {
        let addon = iso.load(&rust_addon(name));
        let js = Js::of(&addon);
        let exports = js.exports(&addon);
        assert_eq!(js.to_f64(js.method(exports, "add", &[js.number(2.0), js.number(40.0)])), 42.0, "{name}");
        let greeting_of = js.to_string(js.method(exports, "greet", &[js.string("lith")]));
        assert_eq!(greeting_of, format!("{greeting}lith"), "{name}");
        // A wrong argument type is napi-rs's own conversion error, thrown as an exception.
        assert!(js.try_call(js.get(exports, "add"), &[js.string("x"), js.number(1.0)]).is_err(), "{name}");
    }
    let addon = iso.load(&rust_addon("napi2"));
    let js = Js::of(&addon);
    let exports = js.exports(&addon);
    let error = js.try_call(js.get(exports, "fail"), &[js.string("boom")]).unwrap_err();
    assert_eq!(js.describe(error), "boom");

    let neon = iso.load(&rust_addon("neon1"));
    let js = Js::of(&neon);
    let exports = js.exports(&neon);
    assert_eq!(js.to_f64(js.method(exports, "add", &[js.number(1.5), js.number(2.0)])), 3.5);
    let object = js.method(exports, "object", &[]);
    assert_eq!(js.to_f64(js.get(object, "seven")), 7.0);
    assert_eq!(js.to_string(js.get(object, "name")), "neon");
    let boxed = js.method(exports, "makeBox", &[js.number(9.0)]);
    assert_eq!(js.type_of(boxed), napi_external);
    assert_eq!(js.to_f64(js.method(exports, "unbox", &[boxed])), 9.0);
    // neon's own type check: a number is not a JsBox.
    assert!(js.try_call(js.get(exports, "unbox"), &[js.number(1.0)]).is_err());

    let c = iso.load(&c_addon("MODERN"));
    let js = Js::of(&c);
    let error = js.try_call(js.get(js.exports(&c), "fail"), &[]).unwrap_err();
    assert_eq!(js.describe(error), "bad input");
    assert_eq!(js.to_string(js.get(error, "code")), "E_TEST");
    let mut is_error = false;
    ok(unsafe { napi_is_error(js.env, error, &mut is_error) });
    assert!(is_error);
    iso.exit();
}

#[test]
fn classes_wrap_their_instances() {
    let iso = Iso::new();
    for name in ["napi2", "napi3"] {
        let addon = iso.load(&rust_addon(name));
        let js = Js::of(&addon);
        let exports = js.exports(&addon);
        let counter = js.get(exports, "Counter");
        assert_eq!(js.type_of(counter), napi_function, "{name}");
        let c = js.new_instance(counter, &[js.number(10.0)]);
        assert_eq!(js.to_f64(js.method_this(c, "inc", &[])), 11.0, "{name}");
        assert_eq!(js.to_f64(js.method_this(c, "inc", &[])), 12.0, "{name}");
        assert_eq!(js.to_f64(js.get(c, "value")), 12.0, "{name}");
        let mut is = false;
        ok(unsafe { napi_instanceof(js.env, c, counter, &mut is) });
        assert!(is, "{name}");
    }
    iso.exit();
}

#[test]
fn instance_data_is_per_environment() {
    let iso = Iso::new();
    let a = iso.load(&rust_addon("napi2"));
    let b = iso.load(&rust_addon("napi3"));
    let n = iso.load(&rust_addon("neon1"));
    let c1 = iso.load(&c_addon("MODERN"));
    let c2 = iso.load(&c_addon("LEGACY"));
    let envs = [a.env(), b.env(), n.env(), c1.env(), c2.env()];
    for (i, x) in envs.iter().enumerate() {
        assert!(envs[i + 1..].iter().all(|y| y != x), "two addons share one environment");
    }
    for (addon, set, tag) in [(a, "setTag", "two"), (b, "setTag", "three"), (n, "setTag", "neon")] {
        let js = Js::of(&addon);
        js.method(js.exports(&addon), set, &[js.string(tag)]);
    }
    for (addon, value) in [(c1, 1.0), (c2, 2.0)] {
        let js = Js::of(&addon);
        js.method(js.exports(&addon), "setInstance", &[js.number(value)]);
    }
    for (addon, get, tag) in [(a, "getTag", "two"), (b, "getTag", "three"), (n, "getTag", "neon")] {
        let js = Js::of(&addon);
        assert_eq!(js.to_string(js.method(js.exports(&addon), get, &[])), tag);
    }
    for (addon, value) in [(c1, 1.0), (c2, 2.0)] {
        let js = Js::of(&addon);
        assert_eq!(js.to_f64(js.method(js.exports(&addon), "getInstance", &[])), value);
    }
    // Replacing instance data drops the old finalizer without running it (Node's documented behaviour).
    let js = Js::of(&c1);
    js.method(js.exports(&c1), "setInstance", &[js.number(3.0)]);
    assert_eq!(js.to_f64(js.method(js.exports(&c1), "getInstance", &[])), 3.0);
    iso.exit();
}

#[test]
fn the_same_addon_in_two_isolates_has_two_environments() {
    let path = c_addon("MODERN");
    let threads: Vec<_> = (0..2)
        .map(|i| {
            let path = path.clone();
            std::thread::spawn(move || {
                let iso = Iso::new();
                let addon = iso.load(&path);
                let js = Js::of(&addon);
                js.method(js.exports(&addon), "setInstance", &[js.number(100.0 + i as f64)]);
                std::thread::sleep(Duration::from_millis(20));
                let got = js.to_f64(js.method(js.exports(&addon), "getInstance", &[]));
                iso.exit();
                got
            })
        })
        .collect();
    let got: Vec<f64> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(got, [100.0, 101.0]);
}

#[test]
fn scheduler_delivers_native_finalizers_without_another_addon_call() {
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    static STATUS: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "C" fn finalize(env: napi_env, _: *mut c_void, _: *mut c_void) {
        if CALLS.fetch_add(1, Ordering::Relaxed) < 3 {
            let mut next = ptr::null_mut();
            napi_create_object(env, &mut next);
            let status = napi_add_finalizer(env, next, ptr::null_mut(), Some(finalize), ptr::null_mut(), ptr::null_mut());
            STATUS.store(status as usize, Ordering::Relaxed);
            napi_throw(env, next);
        }
    }
    let mut iso = Iso::new();
    let addon = iso.load(&c_addon("MODERN"));
    let env = addon.env();
    unsafe {
        let mut scope = ptr::null_mut();
        ok(napi_open_handle_scope(env, &mut scope));
        let mut object = ptr::null_mut();
        ok(napi_create_object(env, &mut object));
        ok(napi_add_finalizer(env, object, ptr::null_mut(), Some(finalize), ptr::null_mut(), ptr::null_mut()));
        ok(napi_close_handle_scope(env, scope));
    }
    let session = iso.session.as_mut().unwrap();
    session.safepoint();
    assert_eq!(CALLS.load(Ordering::Relaxed), 1);
    session.safepoint();
    assert_eq!(CALLS.load(Ordering::Relaxed), 2);
    assert_eq!(STATUS.load(Ordering::Relaxed), napi_ok as usize);
    iso.exit();
    // At exit the rest of the chain runs, as in Node.
    assert_eq!(CALLS.load(Ordering::Relaxed), 4);
    assert_eq!(STATUS.load(Ordering::Relaxed), napi_ok as usize);
}

#[test]
fn wrap_finalizers_under_gc_pressure_run_exactly_once() {
    let iso = Iso::new();
    // C: every finalizer re-enters Node-API (creates an object, deletes its reference) from the safe point. Large
    // rounds also collect inside the callback (allocation pressure), where the finalizers only queue.
    let c = iso.load(&c_addon("MODERN"));
    let js = Js::of(&c);
    let exports = js.exports(&c);
    let mut total = 0.0;
    for round in [1.0, 100.0, 5000.0, 20000.0] {
        js.method(exports, "wrapMany", &[js.number(round)]);
        total += round;
        iso.gc();
        assert_eq!(js.to_f64(js.method(exports, "wrapped", &[])), total, "C round of {round}");
    }
    iso.gc();
    assert_eq!(js.to_f64(js.method(exports, "wrapped", &[])), total);

    // napi-rs: class instances are napi_wrap'd; dropping the last handle drops the Rust value once.
    for name in ["napi2", "napi3"] {
        let addon = iso.load(&rust_addon(name));
        let js = Js::of(&addon);
        let exports = js.exports(&addon);
        let counter = js.get(exports, "Counter");
        const N: f64 = 2000.0;
        for i in 0..N as u32 {
            let mut scope = ptr::null_mut();
            ok(unsafe { napi_open_handle_scope(js.env, &mut scope) });
            let c = js.new_instance(counter, &[js.number(i as f64)]);
            js.method_this(c, "inc", &[]);
            ok(unsafe { napi_close_handle_scope(js.env, scope) });
        }
        iso.gc();
        assert_eq!(js.to_f64(js.method(exports, "drops", &[])), N, "{name}");
        iso.gc();
        assert_eq!(js.to_f64(js.method(exports, "drops", &[])), N, "{name} after a second collection");
    }

    // neon: JsBox is an external whose finalizer runs once.
    let neon = iso.load(&rust_addon("neon1"));
    let js = Js::of(&neon);
    let exports = js.exports(&neon);
    let make = js.get(exports, "makeBox");
    let kept = js.call(make, &[js.number(-1.0)]);
    const M: f64 = 3000.0;
    for i in 0..M as u32 {
        let mut scope = ptr::null_mut();
        ok(unsafe { napi_open_handle_scope(js.env, &mut scope) });
        js.call(make, &[js.number(i as f64)]);
        ok(unsafe { napi_close_handle_scope(js.env, scope) });
    }
    iso.gc();
    assert_eq!(js.to_f64(js.method(exports, "finalized", &[])), M);
    // The box still held by a handle survived every collection.
    assert_eq!(js.to_f64(js.method(exports, "unbox", &[kept])), -1.0);
    iso.exit();
}

#[test]
fn async_work_completes_on_the_isolate_thread() {
    let mut iso = Iso::new();
    let c = iso.load(&c_addon("MODERN"));
    let js = Js::of(&c);
    let exports = js.exports(&c);
    let sink = leak_sink();
    let record = js.recorder(sink);
    js.method(exports, "startWork", &[js.number(100.0), record]);
    iso.pump(|| !sink.lock().is_empty());
    assert_eq!(*sink.lock(), [5050.0]);
    assert_eq!(js.to_f64(js.method(exports, "workStatus", &[])), napi_ok as f64);

    // Cancelled right after queueing: either it had not started (completes with napi_cancelled, result -1) or it had
    // (napi_cancel_async_work fails and it completes normally); never both, never twice.
    sink.lock().clear();
    js.method(exports, "startWork", &[js.number(10.0), record, js.bool(true)]);
    iso.pump(|| !sink.lock().is_empty());
    let status = js.to_f64(js.method(exports, "workStatus", &[]));
    let got = sink.lock()[0];
    if status == napi_cancelled as f64 {
        assert_eq!(got, -1.0);
    } else {
        assert_eq!((status, got), (napi_ok as f64, 55.0));
    }
    // Many at once.
    sink.lock().clear();
    for n in 1..=32 {
        js.method(exports, "startWork", &[js.number(n as f64), record]);
    }
    iso.pump(|| sink.lock().len() == 32);
    let mut got = sink.lock().clone();
    got.sort_by(f64::total_cmp);
    let want: Vec<f64> = (1..=32).map(|n: u32| (n * (n + 1) / 2) as f64).collect();
    assert_eq!(got, want);
    iso.exit();
}

#[test]
fn threadsafe_functions_deliver_in_order() {
    let mut iso = Iso::new();
    let c = iso.load(&c_addon("MODERN"));
    let js = Js::of(&c);
    let sink = leak_sink();
    let record = js.recorder(sink);
    js.method(js.exports(&c), "tsfnFeed", &[record, js.number(500.0)]);
    iso.pump(|| sink.lock().len() == 500);
    assert_eq!(*sink.lock(), (1..=500).map(f64::from).collect::<Vec<_>>());

    let addon = iso.load(&rust_addon("napi2"));
    let js = Js::of(&addon);
    let sink = leak_sink();
    let record = js.recorder(sink);
    js.method(js.exports(&addon), "feed", &[record, js.number(200.0)]);
    iso.pump(|| sink.lock().len() == 200);
    assert_eq!(*sink.lock(), (1..=200).map(f64::from).collect::<Vec<_>>());
    iso.exit();
}

#[test]
fn isolate_exit_runs_the_hooks_lifo() {
    let log = fresh("exit").with_extension("log");
    let _ = std::fs::remove_file(&log);
    let iso = Iso::new();
    let addons = [iso.load(&c_addon("MODERN")), iso.load(&c_addon("LEGACY"))];
    for (addon, name, instance) in [(addons[0], "a", 1.0), (addons[1], "b", 2.0)] {
        let js = Js::of(&addon);
        let exports = js.exports(&addon);
        js.method(exports, "setLog", &[js.string(log.to_str().unwrap()), js.string(name)]);
        js.method(exports, "setInstance", &[js.number(instance)]);
        // Unref'd and never pumped: the three calls are still queued at exit and go to call_js_cb(NULL, ...).
        let sink = leak_sink();
        let record = js.recorder(sink);
        js.method(exports, "tsfnFeed", &[record, js.number(3.0), js.bool(true)]);
    }
    iso.exit();
    let text = std::fs::read_to_string(&log).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let mut want = Vec::new();
    // The environments exit in reverse load order; each in this order: thread-safe functions, cleanup
    // hooks LIFO (the removed one never runs), async cleanup hooks LIFO (Node-API 8: not in the version-6 build `a`),
    // then the instance data.
    for (name, instance) in [("b", 2), ("a", 1)] {
        for event in ["tsfn-drop:1", "tsfn-drop:2", "tsfn-drop:3", "tsfn-finalize", "cleanup:C", "cleanup:B", "cleanup:A"] {
            want.push(format!("{name}:{event}"));
        }
        if name == "b" {
            // "2" finishes on another thread: exit waits for it
            want.extend(["b:async:2".to_string(), "b:async:1".to_string(), "b:async-done".to_string()]);
        }
        want.push(format!("{name}:instance:{instance}"));
    }
    assert_eq!(lines, want);
}

/// A cleanup that takes seconds looks like a hang: exit says once which addon it waits for, and goes on waiting.
#[test]
fn a_slow_cleanup_names_its_addon() {
    let exit = |ms: &str| {
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "isolate_exit_runs_the_hooks_lifo", "--nocapture"]).env("LITH_TEST_CLEANUP_MS", ms).output().unwrap();
        let text = String::from_utf8_lossy(&out.stderr).into_owned();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && stdout.contains("test result: ok. 1 passed;"), "{stdout}{text}");
        text.lines().filter(|l| l.starts_with("lith: waiting for ")).map(str::to_owned).collect::<Vec<_>>()
    };
    let slow = exit("3500");
    assert!(matches!(&slow[..], [line] if line.contains("file://")), "{slow:?}");
    assert!(exit("10").is_empty());
}
