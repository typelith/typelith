//! The Java VM of this process, for `jni` of `lith:ffi`: found and started at run time ([`start`]), or the one that loaded the
//! program ([`adopt`], from `JNI_OnLoad`). Nothing links to it. [`Reference`] is an object as safe code can hold it, [`Fail`] is why
//! something did not work, and [`member`](super::member) has the calls.
// without `rt` nothing calls Java: whoever brings the VM only hands it over (`adopt`)
#![cfg_attr(not(feature = "rt"), allow(dead_code))]
use super::sys::{jclass, jmethodID, jobject, jvalue, Env, Vm, PRIM_ORDER};
use std::sync::{Arc, OnceLock};

/// Why a call did not give a result.
#[derive(Clone, Debug)]
pub enum Fail {
    /// Java threw.
    Java(Thrown),
    /// A value is not what the signature says.
    Type(String),
    /// There is no VM, or it lacks what the call needs.
    Missing(String),
}
pub type Result<T> = std::result::Result<T, Fail>;

/// A Java exception, read when it was caught.
#[derive(Clone, Debug)]
pub struct Thrown {
    pub object: Reference,
    pub class: String,
    pub message: Option<Vec<u16>>,
    /// What `printStackTrace` prints, with the causes.
    pub stack: Vec<u16>,
}

/// An object, held by a global reference until the last clone is gone.
#[derive(Clone, Debug)]
pub struct Reference(Arc<Global>);
#[derive(Debug)]
struct Global(usize);
impl Drop for Global {
    fn drop(&mut self) {
        if let Some(env) = machine().ok().and_then(|m| attached(m.vm)) {
            // SAFETY: the one global reference that `Reference::new` made, and nobody has it any more.
            unsafe { env.delete_global(self.0 as jobject) };
        }
    }
}
impl Reference {
    /// # Safety
    /// `o` must be a live reference of this VM that is not null.
    pub(super) unsafe fn new(env: Env, o: jobject) -> Result<Reference> {
        // SAFETY: caller guarantees `o`.
        let global = unsafe { env.new_global(o) };
        if global.is_null() {
            return Err(Fail::Missing("The Java VM is out of memory".into()));
        }
        Ok(Reference(Arc::new(Global(global as usize))))
    }
    /// Live as long as `self`.
    pub(super) fn raw(&self) -> jobject {
        self.0 .0 as jobject
    }
    pub fn same(&self, other: &Reference) -> Result<bool> {
        // SAFETY: both are live global references.
        Ok(unsafe { env()?.same(self.raw(), other.raw()) })
    }
    pub fn class_name(&self) -> Result<String> {
        let env = env()?;
        // the thread of the program is in no method of Java that would free the reference to the class
        // SAFETY: a live object; its class is a live local reference.
        framed(env, 4, || unsafe { name_of(env, core(env)?, env.object_class(self.raw())) })
    }
    /// The exception that this object is.
    pub fn thrown(&self) -> Result<Thrown> {
        let env = env()?;
        // SAFETY: a live object.
        unsafe { read_thrown(env, self.raw()) }
    }
}

pub(super) struct Machine {
    pub(super) vm: Vm,
    /// A class of the application, whose loader finds the others: a thread of ours has none of its own. Null: the loader of the system does.
    class: usize,
}
static MACHINE: OnceLock<Machine> = OnceLock::new();

fn machine() -> Result<&'static Machine> {
    MACHINE.get().ok_or_else(|| Fail::Missing("There is no Java VM in this process: call jni.start() first".into()))
}
/// Whether there is a VM.
pub fn running() -> bool {
    MACHINE.get().is_some()
}

struct Attached(Vm);
impl Drop for Attached {
    fn drop(&mut self) {
        self.0.detach();
    }
}
thread_local! {
    static ATTACHED: std::cell::RefCell<Option<Attached>> = const { std::cell::RefCell::new(None) };
}
/// The calling thread's env: attached on first use and detached when the thread exits.
pub(super) fn attached(vm: Vm) -> Option<Env> {
    if let Some(env) = vm.get_env() {
        return Some(env);
    }
    let env = vm.attach()?;
    // a thread that is ending already detaches at once: the env of one that is attached twice stays the same
    let _ = ATTACHED.try_with(|a| *a.borrow_mut() = Some(Attached(vm)));
    Some(env)
}
pub(super) fn env() -> Result<Env> {
    attached(machine()?.vm).ok_or_else(|| Fail::Missing("The Java VM does not accept this thread".into()))
}

/// The VM that loaded this library, and a class of the application, whose loader finds the others. A second call changes nothing.
///
/// # Safety
/// `vm` is the VM of the process, `env` the live env of this thread and `class` a live class.
pub unsafe fn adopt(vm: Vm, env: Env, class: jclass) {
    // SAFETY: caller guarantees `class`; the reference stays for the life of the process.
    MACHINE.get_or_init(|| Machine { vm, class: unsafe { env.new_global(class) } as usize });
}

/// The Java home that `home`, else `JAVA_HOME`, else `java` on the path names, and its VM.
#[cfg(feature = "ffi")]
fn library(home: Option<&str>) -> std::result::Result<std::path::PathBuf, String> {
    use std::env;
    use std::path::{Path, PathBuf};
    let named = home.map(|h| ("The directory given to jni.start()", PathBuf::from(h)))
        .or_else(|| env::var_os("JAVA_HOME").filter(|h| !h.is_empty()).map(|h| ("JAVA_HOME", h.into())));
    let file = format!("{}jvm{}", env::consts::DLL_PREFIX, env::consts::DLL_SUFFIX);
    let arch = if env::consts::ARCH == "x86_64" { "amd64" } else { env::consts::ARCH };
    let within = |home: &Path| {
        // the first two since Java 9, the others before
        ["lib/server".to_owned(), "bin/server".into(), "jre/lib/server".into(), "jre/bin/server".into(), format!("jre/lib/{arch}/server"), format!("lib/{arch}/server")]
            .iter().map(|place| home.join(place).join(&file)).find(|f| f.is_file())
    };
    if let Some((what, home)) = named {
        return within(&home).ok_or_else(|| format!("{what} is {}, which has no Java VM ({file})", home.display()));
    }
    let java = format!("java{}", env::consts::EXE_SUFFIX);
    let on_path = env::var_os("PATH").and_then(|path| {
        // the command is often a link into the real home
        env::split_paths(&path).filter_map(|dir| dir.join(&java).canonicalize().ok()).find_map(|java| within(java.parent()?.parent()?))
    });
    on_path.or_else(|| {
        // macOS has a `java` that only asks this
        let out = std::process::Command::new("/usr/libexec/java_home").output().ok().filter(|o| o.status.success())?;
        within(Path::new(String::from_utf8(out.stdout).ok()?.trim()))
    }).ok_or_else(|| "Java was not found: install a JDK or a Java runtime, and set JAVA_HOME to its directory when it is not on the PATH".into())
}

/// Starts the VM. A process has one for its whole life.
#[cfg(feature = "ffi")]
pub fn start(home: Option<&str>, class_path: &[String], options: &[String]) -> std::result::Result<(), String> {
    use super::sys::jni_sys::{jint, JavaVM, JavaVMInitArgs, JavaVMOption, JNI_OK, JNI_VERSION_1_6};
    use std::ffi::{c_void, CString};
    static STARTING: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
    let _one = STARTING.lock();
    if running() {
        return Err("This process has a Java VM already, and can have only one".into());
    }
    let file = library(home)?;
    let path = file.to_str().ok_or("The path of the Java VM is not UTF-8")?;
    let library = crate::kernel::ffi::Library::open(path, false).map_err(|e| format!("{path} could not be loaded: {e}"))?;
    let create = library.symbol("JNI_CreateJavaVM").map_err(|e| format!("{path}: {e}"))?;
    // its threads run until the process ends
    std::mem::forget(library);

    let class_path = std::env::join_paths(class_path).map_err(|e| format!("classPath: {e}"))?;
    // the signals of the process are the program's, and not a request to the VM to shut it down
    let mut all = vec!["-Xrs".to_owned(), format!("-Djava.class.path={}", class_path.to_str().ok_or("classPath is not UTF-8")?)];
    all.extend(stack_option());
    all.extend_from_slice(options);
    let text = all.iter().map(|o| CString::new(o.as_str()).map_err(|_| format!("the option {o:?} has a NUL"))).collect::<std::result::Result<Vec<_>, _>>()?;
    let mut options: Vec<_> = text.iter().map(|o| JavaVMOption { optionString: o.as_ptr().cast_mut(), extraInfo: std::ptr::null_mut() }).collect();
    let mut args = JavaVMInitArgs { version: JNI_VERSION_1_6, nOptions: options.len() as jint, options: options.as_mut_ptr(), ignoreUnrecognized: false };
    let (mut vm, mut env) = (std::ptr::null_mut::<JavaVM>(), std::ptr::null_mut::<c_void>());
    type Create = unsafe extern "system" fn(*mut *mut JavaVM, *mut *mut c_void, *mut c_void) -> jint;
    // SAFETY: `create` is the address of JNI_CreateJavaVM, which has this prototype, and its library stays loaded.
    let create = unsafe { std::mem::transmute::<usize, Create>(create as usize) };
    // SAFETY: the two results are writable, and the arguments live until the call returns.
    let code = unsafe { create(&mut vm, &mut env, (&raw mut args).cast()) };
    if code != JNI_OK || vm.is_null() || env.is_null() {
        return Err(format!("The Java VM did not start (code {code}); it says why on the error output"));
    }
    // SAFETY: the VM that was just made.
    let vm = unsafe { Vm::from_raw(vm) };
    ATTACHED.with(|a| *a.borrow_mut() = Some(Attached(vm)));
    let _ = MACHINE.set(Machine { vm, class: 0 });
    Ok(())
}

/// HotSpot puts guard pages where it thinks that the stack of the first thread ends, which is as far down as `-Xss` says and not the
/// real end. A program that goes deeper would hit them, so they belong at the end of what that thread has.
#[cfg(all(feature = "ffi", target_os = "linux"))]
fn stack_option() -> Option<String> {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: `limit` is writable.
    let known = unsafe { libc::getrlimit(libc::RLIMIT_STACK, &mut limit) } == 0;
    let size = crate::platform::stack::current_bounds().map_or(0, |b| b.upper - b.lower);
    let size = if known && limit.rlim_cur != libc::RLIM_INFINITY { size.max(limit.rlim_cur as usize) } else { size };
    // the largest that HotSpot takes is 1 GB
    (size > 0).then(|| format!("-Xss{}k", size.min(1 << 30) / 1024))
}
#[cfg(all(feature = "ffi", not(target_os = "linux")))]
fn stack_option() -> Option<String> {
    None
}

/// The classes and methods of Java itself that conversions need.
pub(super) struct Core {
    pub(super) loader: Reference,
    class: Reference,
    for_name: usize,
    get_name: usize,
    get_message: usize,
    /// In the order of [`PRIM_ORDER`].
    pub(super) boxes: [Box_; 8],
}
/// `java.lang.Integer` and its like.
pub(super) struct Box_ {
    pub(super) class: Reference,
    value_of: usize,
    value: usize,
}
pub(super) const BOXES: [(&str, &str); 8] = [("Boolean", "boolean"), ("Byte", "byte"), ("Character", "char"), ("Short", "short"), ("Integer", "int"), ("Long", "long"), ("Float", "float"), ("Double", "double")];

pub(super) fn core(env: Env) -> Result<&'static Core> {
    static CORE: OnceLock<Core> = OnceLock::new();
    if let Some(core) = CORE.get() {
        return Ok(core);
    }
    // Two threads may both get here: one result is kept, and the other is the same.
    let core = framed(env, 64, || {
        let class = platform_class(env, "java/lang/Class")?;
        let boxed = |i: usize| -> Result<Box_> {
            let (k, name) = (PRIM_ORDER[i] as char, format!("java/lang/{}", BOXES[i].0));
            let class = platform_class(env, &name)?;
            Ok(Box_ { value_of: id(env, &class, "valueOf", &format!("({k})L{name};"), true)?, value: id(env, &class, &format!("{}Value", BOXES[i].1), &format!("(){k}"), false)?, class })
        };
        // SAFETY: two methods without arguments that return an object; `adopt` keeps the class for the life of the process.
        let loader = unsafe {
            let found = match machine()?.class {
                0 => {
                    let loader = platform_class(env, "java/lang/ClassLoader")?;
                    env.call_static(b'L', loader.raw(), id(env, &loader, "getSystemClassLoader", "()Ljava/lang/ClassLoader;", true)? as jmethodID, &[])
                }
                ours => env.call(b'L', ours as jobject, id(env, &class, "getClassLoader", "()Ljava/lang/ClassLoader;", false)? as jmethodID, &[]),
            };
            Reference::new(env, result(env, found)?.l)?
        };
        Ok(Core {
            loader,
            for_name: id(env, &class, "forName", "(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;", true)?,
            get_name: id(env, &class, "getName", "()Ljava/lang/String;", false)?,
            get_message: id(env, &platform_class(env, "java/lang/Throwable")?, "getMessage", "()Ljava/lang/String;", false)?,
            class,
            boxes: [boxed(0)?, boxed(1)?, boxed(2)?, boxed(3)?, boxed(4)?, boxed(5)?, boxed(6)?, boxed(7)?],
        })
    })?;
    Ok(CORE.get_or_init(|| core))
}
/// A class of the platform, which every loader sees.
fn platform_class(env: Env, name: &str) -> Result<Reference> {
    let class = env.find_class(name);
    if class.is_null() {
        env.clear_exception();
        return Err(Fail::Missing(format!("This Java VM has no class {}", name.replace('/', "."))));
    }
    // SAFETY: the local reference that was just made.
    unsafe { Reference::new(env, class) }
}
fn id(env: Env, class: &Reference, name: &str, desc: &str, fixed: bool) -> Result<usize> {
    // SAFETY: a live class.
    let id = unsafe { env.method_id(class.raw(), name, desc, fixed) };
    if id.is_null() {
        env.clear_exception();
        return Err(Fail::Missing(format!("This Java VM has no method {name}{desc}")));
    }
    Ok(id as usize)
}

/// Runs `f` with a frame for its local references.
pub(super) fn framed<T>(env: Env, capacity: usize, f: impl FnOnce() -> Result<T>) -> Result<T> {
    if !env.push_frame(capacity as i32) {
        env.clear_exception();
        return Err(Fail::Missing("The Java VM is out of memory".into()));
    }
    struct Frame(Env);
    impl Drop for Frame {
        fn drop(&mut self) {
            self.0.pop_frame();
        }
    }
    let _frame = Frame(env);
    f()
}

/// `value`, or the exception that is pending.
pub(super) fn result(env: Env, value: jvalue) -> Result<jvalue> {
    match env.take_exception() {
        None => Ok(value),
        // SAFETY: the exception that was pending is a live local reference, and nobody else has it.
        Some(t) => Err(unsafe {
            let thrown = read_thrown(env, t);
            env.delete_local(t);
            thrown.map_or_else(|e| e, Fail::Java)
        }),
    }
}
/// # Safety
/// `t` must be a live `java.lang.Throwable`.
unsafe fn read_thrown(env: Env, t: jobject) -> Result<Thrown> {
    let core = core(env)?;
    framed(env, 16, || {
        // Asking an exception about itself can throw too; then that part is empty.
        // SAFETY: caller guarantees `t`, and each method is one of its class or of the class of the receiver.
        unsafe {
            let message = env.call(b'L', t, core.get_message as jmethodID, &[]).l;
            let message = if env.clear_exception() || message.is_null() { None } else { Some(env.string_units(message)) };
            let stack = stack_of(env, t);
            env.clear_exception();
            Ok(Thrown { object: Reference::new(env, t)?, class: name_of(env, core, env.object_class(t))?, message, stack: stack.unwrap_or_default() })
        }
    })
}
/// # Safety
/// `t` must be a live `java.lang.Throwable`.
unsafe fn stack_of(env: Env, t: jobject) -> Option<Vec<u16>> {
    let class = |name: &str| Some(env.find_class(name)).filter(|c| !c.is_null());
    // SAFETY: classes and ids are checked before they are used, and the arguments are those of the descriptors.
    unsafe {
        let method = |class: jclass, name: &str, desc: &str| Some(env.method_id(class, name, desc, false)).filter(|m| !m.is_null());
        let object = |class: jclass, args: &str, values: &[jvalue]| Some(env.new_object(class, method(class, "<init>", args)?, values)).filter(|o| !o.is_null());
        let (text, printer) = (class("java/io/StringWriter")?, class("java/io/PrintWriter")?);
        let writer = object(text, "()V", &[])?;
        let print = object(printer, "(Ljava/io/Writer;)V", &[jvalue { l: writer }])?;
        env.call(b'V', t, method(class("java/lang/Throwable")?, "printStackTrace", "(Ljava/io/PrintWriter;)V")?, &[jvalue { l: print }]);
        if env.exception_check() {
            return None;
        }
        let all = env.call(b'L', writer, method(text, "toString", "()Ljava/lang/String;")?, &[]).l;
        (!env.exception_check() && !all.is_null()).then(|| env.string_units(all))
    }
}
/// # Safety
/// `class` must be a live class.
pub(super) unsafe fn name_of(env: Env, core: &Core, class: jclass) -> Result<String> {
    // SAFETY: caller guarantees `class`; `getName` takes nothing and returns a string.
    unsafe {
        let name = result(env, env.call(b'L', class, core.get_name as jmethodID, &[]))?.l;
        let text = String::from_utf16_lossy(&env.string_units(name));
        env.delete_local(name);
        Ok(text)
    }
}
/// The class of a name as `Class.forName` takes it (`java.util.Map$Entry`, `[I`).
pub(super) fn class_named(env: Env, name: &str) -> Result<Reference> {
    let core = core(env)?;
    framed(env, 8, || {
        let text = env.new_string(&name.encode_utf16().collect::<Vec<_>>());
        // SAFETY: a static method of java.lang.Class with the arguments of its descriptor.
        unsafe {
            let found = env.call_static(b'L', core.class.raw(), core.for_name as jmethodID, &[jvalue { l: text }, jvalue { z: false }, jvalue { l: core.loader.raw() }]);
            Reference::new(env, result(env, found)?.l)
        }
    })
}
impl Box_ {
    /// The object for a primitive value of this kind.
    pub(super) fn wrap(&self, env: Env, value: jvalue) -> Result<jobject> {
        // SAFETY: `valueOf` takes one value of this kind, which the caller took from a type of the same kind.
        unsafe { Ok(result(env, env.call_static(b'L', self.class.raw(), self.value_of as jmethodID, &[value]))?.l) }
    }
    /// # Safety
    /// `o` must be a live object of this class.
    pub(super) unsafe fn unwrap(&self, env: Env, kind: u8, o: jobject) -> jvalue {
        // SAFETY: caller guarantees `o`; the method takes nothing and returns this kind.
        unsafe { env.call(kind, o, self.value as jmethodID, &[]) }
    }
}
