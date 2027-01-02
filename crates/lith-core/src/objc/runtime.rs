//! Objects, frameworks, and the calls of methods and blocks.
//!
//! A call runs in an autorelease pool of its own and inside a `@catch`. The signature that the program declared is compared with the one
//! that the runtime has for the method of that very object, the first time that an object of a class is used with it.
use super::abi::{bytes, Head, Memory, Passing};
use super::types::{Family, Object, Scalar, Signature, Type};
use super::value::{self, Frame};
use super::{Fail, Result, Value};
use crate::seat::inside;
use objc2::encode::EncodingBox;
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, Sel};
use objc2::{exception, ffi, msg_send};
use parking_lot::Mutex;
use std::ffi::{c_void, CStr, CString};
use std::panic::AssertUnwindSafe;
use std::ptr::NonNull;
use std::sync::{Arc, OnceLock};

// ---- Objects

struct Held {
    object: NonNull<AnyObject>,
    /// It came on the main thread. An object of a window has to be released there, because that can end it.
    main: bool,
}
// SAFETY: retaining and releasing is safe on every thread. Which thread may use an object is between the program and the framework.
unsafe impl Send for Held {}
// SAFETY: as above; nothing in it changes.
unsafe impl Sync for Held {}
impl Drop for Held {
    fn drop(&mut self) {
        extern "C" fn release(object: *mut c_void) {
            // SAFETY: the one reference that `Held` had.
            pool(|| unsafe { ffi::objc_release(object.cast()) });
        }
        let object = self.object.as_ptr().cast();
        if self.main && !is_main_thread() {
            // SAFETY: the function takes the reference, once.
            unsafe { dispatch_async_f(main_queue(), object, release) }
        } else {
            release(object);
        }
    }
}
/// An object that the program holds.
#[derive(Clone)]
pub struct Reference(Arc<Held>);
impl std::fmt::Debug for Reference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.class_name())
    }
}
impl Reference {
    /// # Safety
    /// `object` must be nil or a live object, a reference to which the caller gives away.
    pub(super) unsafe fn owned(object: *mut AnyObject) -> Option<Reference> {
        NonNull::new(object).map(|object| Reference(Arc::new(Held { object, main: is_main_thread() })))
    }
    /// # Safety
    /// `object` must be nil or a live object.
    pub(super) unsafe fn retained(object: *mut AnyObject) -> Option<Reference> {
        // SAFETY: by the caller.
        unsafe { Reference::owned(ffi::objc_retain(object)) }
    }
    /// A block may be on the stack of its maker, and has to be copied to stay.
    ///
    /// # Safety
    /// `block` must be nil or a live block.
    pub(super) unsafe fn block(block: *mut AnyObject) -> Option<Reference> {
        // SAFETY: by the caller.
        unsafe { Reference::owned(ffi::objc_retainBlock(block)) }
    }
    pub(super) fn raw(&self) -> *mut AnyObject {
        self.0.object.as_ptr()
    }
    pub fn address(&self) -> u64 {
        self.raw() as u64
    }
    pub fn is_same(&self, other: &Reference) -> bool {
        self.0.object == other.0.object
    }
    pub fn class_name(&self) -> String {
        // SAFETY: a live object.
        unsafe { CStr::from_ptr(ffi::object_getClassName(self.raw())) }.to_string_lossy().into_owned()
    }
    pub fn responds(&self, selector: &str) -> Result<bool> {
        let selector = selector_named(selector)?;
        // SAFETY: a live object; every object of NSObject and NSProxy has this method.
        protected(|| Ok(unsafe { msg_send![self.raw(), respondsToSelector: selector] }))
    }
    /// What it says of itself.
    pub fn description(&self) -> Result<Vec<u16>> {
        protected(|| {
            // SAFETY: a live object; every object has this method.
            let text: *mut AnyObject = unsafe { msg_send![self.raw(), description] };
            // SAFETY: nil or a live object.
            Ok(unsafe { Reference::retained(text) }.map_or_else(Vec::new, |t| value::units(&t)))
        })
    }
    /// The object as a value of a type, or an error if it is none.
    pub fn convert(&self, t: &Type) -> Result<Value> {
        protected(|| value::read_object(t, Some(self.clone()), &|| "The object".into()))
    }
    pub fn make(t: &Type, v: &Value) -> Result<Reference> {
        protected(|| match t {
            Type::Object(o) => value::object_for(o, v, &|| "The value".into())?.ok_or_else(|| Fail::Type(format!("The value must be {t}"))),
            _ => Err(Fail::Type(format!("There is no object for {t}"))),
        })
    }
    /// The object at an address that a C function gave. `owned`: with a reference that belongs to the program.
    pub fn at(address: u64, owned: bool) -> Option<Reference> {
        // SAFETY: the program asserts it, as for every address that it gives to lith:ffi.
        unsafe { if owned { Reference::owned(address as *mut AnyObject) } else { Reference::retained(address as *mut AnyObject) } }
    }
}

/// Runs `body` in an autorelease pool.
pub(super) fn pool<R>(body: impl FnOnce() -> R) -> R {
    struct Pool(*mut c_void);
    impl Drop for Pool {
        fn drop(&mut self) {
            // SAFETY: the pool that was pushed on this thread, and every pool after it is gone.
            unsafe { ffi::objc_autoreleasePoolPop(self.0) }
        }
    }
    // SAFETY: popped below in the order of the stack.
    let _pool = Pool(unsafe { ffi::objc_autoreleasePoolPush() });
    body()
}
/// The same, and an exception of Objective-C is a failure.
pub(super) fn protected<R>(body: impl FnOnce() -> Result<R>) -> Result<R> {
    pool(|| exception::catch(AssertUnwindSafe(body)).unwrap_or_else(|e| Err(raised(e))))
}
fn raised(e: Option<objc2::rc::Retained<exception::Exception>>) -> Fail {
    let Some(e) = e else { return Fail::Missing("nil was thrown as an exception".into()) };
    // SAFETY: the one reference of `e`, which is an object.
    let e = unsafe { Reference::owned(objc2::rc::Retained::into_raw(e).cast()) }.expect("an exception is no nil");
    let (mut name, mut reason) = (e.class_name().encode_utf16().collect(), Vec::new());
    if value::is_kind(e.raw(), "NSException") {
        // SAFETY: an NSException has both methods, which return a string or nil.
        unsafe {
            if let Some(text) = Reference::retained(msg_send![e.raw(), name]) { name = value::units(&text) }
            if let Some(text) = Reference::retained(msg_send![e.raw(), reason]) { reason = value::units(&text) }
        }
    }
    Fail::Exception(e, name, reason)
}

// ---- The main thread

#[repr(C)]
struct Queue { _opaque: [u8; 0] }
unsafe extern "C" {
    static _dispatch_main_q: Queue;
    fn dispatch_async_f(queue: *const Queue, context: *mut c_void, work: extern "C" fn(*mut c_void));
}
fn main_queue() -> *const Queue {
    &raw const _dispatch_main_q
}
pub(super) fn is_main_thread() -> bool {
    // SAFETY: it takes nothing.
    unsafe { libc::pthread_main_np() != 0 }
}
/// Runs `job` on the main thread, at once if this is it. It needs the run loop there, which every program for macOS has
/// (main_thread.m), and the host of an application.
pub fn on_main(job: impl FnOnce() + Send + 'static) -> Result<()> {
    extern "C" fn run(job: *mut c_void) {
        // SAFETY: the box of the call below, which comes here once.
        let job = unsafe { Box::from_raw(job.cast::<Box<dyn FnOnce() + Send>>()) };
        job();
    }
    if is_main_thread() {
        job();
        return Ok(());
    }
    if !crate::platform::main_loop_runs() {
        return Err(Fail::Missing("thread: \"main\" needs the run loop of the main thread, and none is running in this process".into()));
    }
    let job: Box<dyn FnOnce() + Send> = Box::new(job);
    // SAFETY: `run` takes the box.
    unsafe { dispatch_async_f(main_queue(), Box::into_raw(Box::new(job)).cast(), run) };
    Ok(())
}

// ---- Frameworks, and what they export

/// Loads a framework by its name, or any library by its path.
pub fn load(name: &str) -> Result<()> {
    let path = if name.contains('/') { name.to_owned() } else { format!("/System/Library/Frameworks/{name}.framework/{name}") };
    let path = c_string(&path)?;
    // SAFETY: a library runs its initializers, which is what the program asks for.
    if unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_LAZY | libc::RTLD_GLOBAL) }.is_null() {
        // SAFETY: the text of this thread's last error.
        let error = unsafe { libc::dlerror() };
        // SAFETY: a text that lives until the next call here.
        let error = if error.is_null() { String::new() } else { unsafe { CStr::from_ptr(error) }.to_string_lossy().into_owned() };
        return Err(Fail::Missing(format!("{name} cannot be loaded: {error}")));
    }
    Ok(())
}
/// Strings, arrays and errors are of this framework, so every use of the runtime needs it. A program that has no such use does not.
pub(super) fn foundation() {
    static LOADED: OnceLock<bool> = OnceLock::new();
    LOADED.get_or_init(|| load("Foundation").is_ok());
}
/// The address of what a loaded library exports under this name.
fn exported(name: &str) -> Result<*mut c_void> {
    foundation();
    let symbol = c_string(name)?;
    // SAFETY: it looks among everything that is loaded.
    let at = unsafe { libc::dlsym(libc::RTLD_DEFAULT, symbol.as_ptr()) };
    if at.is_null() {
        return Err(Fail::Missing(format!("There is no {name}: is its framework loaded (objc.load), and does this version of the system have it?")));
    }
    Ok(at)
}
/// A constant that a framework exports. The runtime does not know its type, so the program asserts it, as that of every C function.
pub fn constant(name: &str, t: &Type) -> Result<Value> {
    let at = exported(name)?;
    let mut memory: Memory = vec![0; t.size().div_ceil(8).max(1)];
    // SAFETY: the program asserts that there is a value of this type.
    unsafe { std::ptr::copy_nonoverlapping(at.cast::<u8>(), memory.as_mut_ptr().cast(), t.size()) };
    // SAFETY: as above.
    protected(|| unsafe { value::read(t, bytes(&memory), &|| name.into()) })
}

fn c_string(text: &str) -> Result<CString> {
    CString::new(text).map_err(|_| Fail::Type(format!("{text:?} has a zero character in it")))
}
pub(super) fn selector_named(name: &str) -> Result<Sel> {
    c_string(name).map(|n| Sel::register(&n))
}

#[derive(Clone, Debug)]
pub struct Class {
    pub(super) class: &'static AnyClass,
    pub name: Arc<str>,
}
impl Class {
    pub fn find(name: &str) -> Result<Class> {
        foundation();
        let class = AnyClass::get(&c_string(name)?);
        let class = class.ok_or_else(|| Fail::Missing(format!("There is no class {name}: is its framework loaded (objc.load), and does this version of the system have it?")))?;
        Ok(Class { class, name: name.into() })
    }
    pub fn object(&self) -> Reference {
        // SAFETY: a class is an object that always lives.
        unsafe { Reference::retained(std::ptr::from_ref(self.class).cast_mut().cast()) }.expect("a class is no nil")
    }
    /// The getter and the setter of a property, where the class names them itself.
    pub fn property(&self, name: &str, fixed: bool) -> (Option<String>, Option<String>) {
        let class = if fixed { self.class.metaclass() } else { self.class };
        let Ok(name) = c_string(name) else { return (None, None) };
        // SAFETY: a live class and a name.
        let property = unsafe { ffi::class_getProperty(class, name.as_ptr()) };
        let attribute = |which: &CStr| {
            if property.is_null() { return None }
            // SAFETY: a live property; the text is a copy, which is freed.
            unsafe {
                let text = ffi::property_copyAttributeValue(property, which.as_ptr());
                let copy = (!text.is_null()).then(|| CStr::from_ptr(text).to_string_lossy().into_owned());
                libc::free(text.cast());
                copy
            }
        };
        (attribute(c"G"), attribute(c"S"))
    }
}
#[derive(Clone, Debug)]
pub struct Protocol {
    pub(super) protocol: &'static AnyProtocol,
    pub name: Arc<str>,
}
impl Protocol {
    /// A protocol is known at run time only if a loaded library uses it.
    pub fn find(name: &str) -> Result<Option<Protocol>> {
        foundation();
        Ok(AnyProtocol::get(&c_string(name)?).map(|protocol| Protocol { protocol, name: name.into() }))
    }
    /// The encoding of one of its methods, and whether an object has to have it.
    pub(super) fn method(&self, selector: Sel) -> Option<(String, bool)> {
        [true, false].into_iter().find_map(|required| {
            // SAFETY: a live protocol.
            let d = unsafe { ffi::protocol_getMethodDescription(self.protocol, selector, Bool::new(required), Bool::YES) };
            // SAFETY: the text belongs to the protocol.
            (!d.types.is_null()).then(|| (unsafe { CStr::from_ptr(d.types) }.to_string_lossy().into_owned(), required))
        })
    }
    /// The methods that an object has to have, with those of the protocols that this one includes.
    pub(super) fn required(&self) -> Vec<Sel> {
        let mut out = Vec::new();
        let mut count = 0;
        // SAFETY: a live protocol; the list is a copy of `count` items, which is freed.
        unsafe {
            let list = ffi::protocol_copyMethodDescriptionList(self.protocol, Bool::YES, Bool::YES, &mut count);
            out.extend((0..count as usize).filter_map(|i| (*list.add(i)).name));
            libc::free(list.cast());
        }
        for other in self.protocol.adopted_protocols().iter() {
            // SAFETY: a protocol always lives.
            let protocol: &'static AnyProtocol = unsafe { &*std::ptr::from_ref::<AnyProtocol>(other) };
            out.extend(Protocol { protocol, name: "".into() }.required());
        }
        out
    }
}

// ---- Signatures

/// What the runtime knows of a method or a block.
pub(super) struct Known { result: EncodingBox, arguments: Vec<EncodingBox> }
impl Known {
    /// From an encoding such as `v24@0:8@16`, without the first `hidden` arguments.
    pub(super) fn parse(types: &str, hidden: usize) -> Option<Known> {
        // a block can have its own signature in `<>`, which is no part of what is compared
        let mut plain = String::with_capacity(types.len());
        let mut depth = 0;
        for c in types.chars() {
            match c {
                '<' if depth > 0 || plain.ends_with("@?") => depth += 1,
                '>' if depth > 0 => depth -= 1,
                _ if depth == 0 => plain.push(c),
                _ => {}
            }
        }
        let (mut rest, mut all) = (plain.as_str(), Vec::new());
        while !rest.is_empty() {
            all.push(EncodingBox::from_start_of_str(&mut rest).ok()?);
            rest = rest.trim_start_matches(|c: char| c.is_ascii_digit() || c == '-' || c == '+');
        }
        (all.len() > hidden).then(|| Known { result: all.remove(0), arguments: all.split_off(hidden) })
    }
    fn of_method(class: &AnyClass, selector: Sel) -> Option<Known> {
        let method = class.instance_method(selector)?;
        // SAFETY: a live method, to which the text belongs.
        let types = unsafe { ffi::method_getTypeEncoding(method) };
        // SAFETY: as above.
        (!types.is_null()).then(|| unsafe { CStr::from_ptr(types) }.to_str().ok()).flatten().and_then(|t| Known::parse(t, 2))
    }
    /// For an object that answers for others, as a proxy does.
    fn of_object(object: *mut AnyObject, selector: Sel) -> Option<Known> {
        // SAFETY: every object of NSObject and NSProxy has the first method, which gives nil or an NSMethodSignature, and that has the others.
        unsafe {
            let signature: *mut AnyObject = msg_send![object, methodSignatureForSelector: selector];
            if signature.is_null() { return None }
            let parse = |text: *const std::ffi::c_char| CStr::from_ptr(text).to_str().ok().and_then(|t| EncodingBox::from_start_of_str(&mut &*t).ok());
            let count: usize = msg_send![signature, numberOfArguments];
            let arguments = (2..count).map(|i| parse(msg_send![signature, getArgumentTypeAtIndex: i])).collect::<Option<_>>()?;
            Some(Known { result: parse(msg_send![signature, methodReturnType])?, arguments })
        }
    }
    pub(super) fn check(&self, label: &str, declared: &Signature) -> Result<()> {
        if self.arguments.len() != declared.arguments.len() {
            return Err(Fail::Type(format!("{label} takes {} arguments, and is declared with {}", self.arguments.len(), declared.arguments.len())));
        }
        let declared = declared.arguments.iter().enumerate().map(|(i, t)| (format!("Argument {}", i + 1), t)).chain([("The result".to_owned(), &declared.result)]);
        for ((what, t), known) in declared.zip(self.arguments.iter().chain([&self.result])) {
            if !fits(t, known) {
                return Err(Fail::Type(format!("{what} of {label} is {}, and is declared as {t}", describe(known))));
            }
        }
        Ok(())
    }
}
/// Whether a value that is declared as `t` is passed as one of `known`, and means the same.
fn fits(t: &Type, known: &EncodingBox) -> bool {
    use EncodingBox as E;
    match (t, known) {
        (Type::Void, E::Void) | (Type::Selector, E::Sel) | (Type::Pointer, E::Pointer(_) | E::String) | (Type::Block(_), E::Block) => true,
        (Type::Scalar(s), _) => match s {
            // `BOOL` is a `signed char` on a Mac with an Intel processor
            Scalar::Bool => matches!(known, E::Bool) || cfg!(target_arch = "x86_64") && matches!(known, E::Char),
            Scalar::I8 => matches!(known, E::Char),
            Scalar::U8 => matches!(known, E::UChar),
            Scalar::I16 => matches!(known, E::Short),
            Scalar::U16 => matches!(known, E::UShort),
            // `l` is 32 bits wide, whatever `long` is
            Scalar::I32 => matches!(known, E::Int | E::Long),
            Scalar::U32 => matches!(known, E::UInt | E::ULong),
            Scalar::I64 => matches!(known, E::LongLong),
            Scalar::U64 => matches!(known, E::ULongLong),
            Scalar::F32 => matches!(known, E::Float),
            Scalar::F64 => matches!(known, E::Double),
        },
        (Type::Object(Object::Class), E::Class | E::Object) => true,
        (Type::Object(Object::Class), _) => false,
        (Type::Object(Object::Any(None)), E::Object | E::Class | E::Block) => true,
        (Type::Object(Object::Foundation), E::Object) => true,
        (Type::Object(Object::Foundation), E::Pointer(of)) => matches!(&**of, E::Void) || matches!(&**of, E::Struct(_, fields) if fields.is_empty()),
        (Type::Object(_), E::Object) => true,
        (Type::Object(o), E::Pointer(of)) => matches!(&**of, E::Struct(name, _) if value::bridged(o) == Some(name)),
        (Type::Out(of), E::Pointer(known)) => fits(of, known),
        (Type::Error, E::Pointer(of)) => matches!(**of, E::Object),
        (Type::Struct(fields), E::Struct(_, known)) => fields.len() == known.len() && fields.iter().zip(known).all(|(t, k)| fits(t, k)),
        _ => false,
    }
}
/// An encoding as the type that is written for it.
fn describe(known: &EncodingBox) -> String {
    use EncodingBox as E;
    match known {
        E::Void => "void".into(),
        E::Bool => "bool".into(),
        E::Char => if cfg!(target_arch = "x86_64") { "bool or int8".into() } else { "int8".into() },
        E::UChar => "uint8".into(),
        E::Short => "int16".into(),
        E::UShort => "uint16".into(),
        E::Int | E::Long => "int32".into(),
        E::UInt | E::ULong => "uint32".into(),
        E::LongLong => "int64".into(),
        E::ULongLong => "uint64".into(),
        E::Float => "float".into(),
        E::Double => "double".into(),
        E::Sel => "SEL".into(),
        E::Class => "Class".into(),
        E::Object => "an object".into(),
        E::Block => "a block".into(),
        E::String => "pointer".into(),
        E::Pointer(of) => match &**of {
            E::Struct(_, fields) if fields.is_empty() => "pointer or CFTypeRef".into(),
            E::Struct(..) | E::Void | E::Unknown | E::Pointer(_) | E::None => "pointer".into(),
            of => format!("pointer, or a pointer to {}", describe(of)),
        },
        E::Struct(_, fields) => format!("a struct of {}", fields.iter().map(describe).collect::<Vec<_>>().join(", ")),
        other => format!("of a type that is not supported ({other})"),
    }
}

// ---- Calls

/// The numbers are those of packages/std/src/lith/objc.ts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Method = 0,
    Static = 1,
    /// `alloc` and a method of the `init` family
    Init = 2,
    /// The implementation of this very class, also when that of the object overrides it
    Super = 3,
}
impl Kind {
    pub fn of(number: u32) -> Option<Kind> {
        [Kind::Method, Kind::Static, Kind::Init, Kind::Super].get(number as usize).copied()
    }
}

/// A method with the signature that the program declared.
#[derive(Debug)]
pub struct Member {
    /// None for a method of a protocol
    class: Option<Class>,
    kind: Kind,
    selector: Sel,
    signature: Signature,
    passing: Passing,
    owned: bool,
    label: Arc<str>,
    /// The classes whose method was compared with the signature
    checked: Mutex<Vec<usize>>,
}
impl Member {
    /// `owner` is the name of the class or the protocol.
    pub fn new(class: Option<Class>, owner: &str, selector: &str, signature: Signature, kind: Kind) -> Result<Member> {
        foundation();
        let label: Arc<str> = format!("{}[{owner} {selector}]", if kind == Kind::Static { '+' } else { '-' }).into();
        let colons = selector.matches(':').count();
        if colons != signature.arguments.len() {
            return Err(Fail::Type(format!("{label} takes {colons} arguments, one for each colon, and is declared with {}", signature.arguments.len())));
        }
        let family = Family::of(selector);
        match (family, kind) {
            (Family::Init, Kind::Init) => {}
            (_, Kind::Init) => return Err(Fail::Type(format!("{label} makes no object: a constructor starts with init"))),
            (Family::Init, _) => return Err(Fail::Type(format!("{label} is a constructor: use constructorMethod, which also allocates the object"))),
            (Family::Alloc, _) => return Err(Fail::Type(format!("{label} would give an object that is not initialized: use constructorMethod"))),
            _ if unmanaged(selector) => return Err(Fail::Type(format!("{label} is not for programs: objects are released with close or using"))),
            _ => {}
        }
        let passing = passing(&signature, 2, &label)?;
        let owned = (family == Family::Owned || kind == Kind::Init) && counted(&signature.result);
        Ok(Member { class, kind, selector: selector_named(selector)?, signature, passing, owned, label, checked: Mutex::default() })
    }

    /// Calls it. The first value is the object, for what belongs to one. Gives the result and then what is behind each pointer.
    pub fn call(&self, values: &[Value]) -> Result<Vec<Value>> {
        let (object, values) = match (self.kind, values) {
            (Kind::Static | Kind::Init, _) => (None, values),
            (_, [Value::Object(o), rest @ ..]) => (Some(o), rest),
            _ => return Err(Fail::Type(format!("{} needs an object", self.label))),
        };
        protected(|| {
            // the class whose instance method it is: a method of a class is one of the class of the class
            let (mut receiver, found) = match (object, &self.class) {
                (Some(o), class) => {
                    if let Some(class) = class.as_ref().filter(|c| !value::is_kind_of(o.raw(), c.class)) {
                        return Err(Fail::Type(format!("The object of {} must be {}, not {}", self.label, class.name, o.class_name())));
                    }
                    // SAFETY: a live object, which has a class.
                    let own: &AnyClass = unsafe { &*ffi::object_getClass(o.raw()) };
                    (o.raw(), if self.kind == Kind::Super { self.class.as_ref().map_or(own, |c| c.class) } else { own })
                }
                (None, Some(class)) => (std::ptr::from_ref(class.class).cast_mut().cast::<AnyObject>(), if self.kind == Kind::Static { class.class.metaclass() } else { class.class }),
                (None, None) => return Err(Fail::Type(format!("{} needs a class", self.label))),
            };
            self.check(receiver, found)?;
            let mut frame = Frame::default();
            let mut memory = vec![vec![0], vec![0]];
            frame.fill(&self.signature, values, &mut memory, &self.label)?;
            let function = if self.kind == Kind::Super {
                found.instance_method(self.selector).map(|m| m.implementation() as *const c_void).ok_or_else(|| self.missing(&found.name().to_string_lossy()))?
            } else {
                message(&self.passing)
            };
            let _inside = inside(&self.label);
            if self.kind == Kind::Init {
                // SAFETY: every class has `alloc`; the object is given to the method of the `init` family.
                receiver = unsafe { msg_send![receiver, alloc] };
            }
            memory[0][0] = receiver as u64;
            // SAFETY: a selector is a pointer.
            memory[1][0] = unsafe { std::mem::transmute::<Sel, *const c_void>(self.selector) } as u64;
            // SAFETY: the method of this object has this signature, as far as the runtime knows, and the values were made for it.
            unsafe { frame.call(&self.signature, &self.passing, function, &memory, self.owned, &self.label) }
        })
    }
    fn missing(&self, class: &str) -> Fail {
        Fail::Type(format!("{class} has no method {}", self.label))
    }
    fn check(&self, receiver: *mut AnyObject, class: &AnyClass) -> Result<()> {
        let key = std::ptr::from_ref(class) as usize;
        if self.checked.lock().contains(&key) {
            return Ok(());
        }
        let known = Known::of_method(class, self.selector);
        let known = match known {
            // the object of `init` is not there yet, and a class answers as an object
            None if matches!(self.kind, Kind::Method | Kind::Static) => Known::of_object(receiver, self.selector),
            known => known,
        };
        known.ok_or_else(|| self.missing(&class.name().to_string_lossy()))?.check(&self.label, &self.signature)?;
        self.checked.lock().push(key);
        Ok(())
    }
}
/// The function that finds the method of an object.
fn message(passing: &Passing) -> *const c_void {
    #[cfg(not(target_arch = "aarch64"))]
    if passing.returns_in_memory() {
        return ffi::objc_msgSend_stret as *const c_void;
    }
    let _ = passing;
    ffi::objc_msgSend as *const c_void
}
/// Whether the memory rules of Objective-C apply to a value.
pub(super) fn counted(t: &Type) -> bool {
    matches!(t, Type::Object(o) if !matches!(o, Object::Class | Object::Foundation)) || matches!(t, Type::Block(_))
}
/// What ARC does not let a program call or override.
pub(super) fn unmanaged(selector: &str) -> bool {
    ["retain", "release", "autorelease", "retainCount", "dealloc"].contains(&selector)
}
pub(super) fn passing(signature: &Signature, hidden: usize, label: &str) -> Result<Passing> {
    let pointer = Type::Pointer;
    let parameters = std::iter::repeat_n(&pointer, hidden).chain(signature.arguments.iter().map(|a| &**a));
    Passing::of(parameters, &signature.result).map_err(|e| Fail::Type(format!("{label} cannot be called: {e}")))
}

/// The signature of blocks that the program calls.
#[derive(Debug)]
pub struct Callable { signature: Signature, passing: Passing, label: Arc<str> }
impl Callable {
    pub fn new(signature: Signature) -> Result<Callable> {
        let label: Arc<str> = "the block".into();
        Ok(Callable { passing: passing(&signature, 1, &label)?, signature, label })
    }
    /// A block that was compiled with its signature, which nearly all are, is compared with the declaration.
    pub fn call(&self, block: &Reference, values: &[Value]) -> Result<Vec<Value>> {
        protected(|| {
            if !value::is_kind(block.raw(), "NSBlock") {
                return Err(Fail::Type(format!("The object must be a block, not {}", block.class_name())));
            }
            let head = block.raw().cast::<Head>();
            // SAFETY: a live block starts with these five words. Its descriptor has two words, two functions if the block says so, and then
            // the text of the signature if it says so; one that says it is a small descriptor is of another form.
            let (invoke, known) = unsafe {
                const COPIES: i32 = 1 << 25;
                const SIGNATURE: i32 = 1 << 30;
                const SMALL: i32 = 1 << 22;
                let (flags, descriptor) = ((*head).flags, (*head).descriptor.cast::<*const std::ffi::c_char>());
                let text = (flags & SIGNATURE != 0 && flags & SMALL == 0).then(|| *descriptor.add(if flags & COPIES != 0 { 4 } else { 2 })).filter(|t| !t.is_null());
                ((*head).invoke, text.and_then(|t| CStr::from_ptr(t).to_str().ok()).and_then(|t| Known::parse(t, 1)))
            };
            if let Some(known) = known {
                known.check(&self.label, &self.signature)?;
            }
            let mut frame = Frame::default();
            let mut memory = vec![vec![block.address()]];
            frame.fill(&self.signature, values, &mut memory, &self.label)?;
            let _inside = inside(&self.label);
            // SAFETY: the function of this block, which has this signature as far as the block says, and the values were made for it.
            unsafe { frame.call(&self.signature, &self.passing, invoke, &memory, false, &self.label) }
        })
    }
}

/// A C function that a loaded library exports.
#[derive(Debug)]
pub struct Exported { function: usize, signature: Signature, passing: Passing, owned: bool, label: Arc<str> }
impl Exported {
    /// `owned`: the result comes with a reference that belongs to the caller. The runtime knows nothing of a C function, so the program
    /// asserts the signature, as for every function of lith:ffi.
    pub fn find(name: &str, signature: Signature, owned: bool) -> Result<Exported> {
        if owned && !matches!(*signature.result, Type::Object(_) | Type::Block(_)) {
            return Err(Fail::Type(format!("The result of {name} is {}, which nobody owns", signature.result)));
        }
        let function = exported(name)? as usize;
        Ok(Exported { function, passing: passing(&signature, 0, name)?, signature, owned, label: name.into() })
    }
    pub fn call(&self, values: &[Value]) -> Result<Vec<Value>> {
        protected(|| {
            let (mut frame, mut memory) = (Frame::default(), Vec::new());
            frame.fill(&self.signature, values, &mut memory, &self.label)?;
            let _inside = inside(&self.label);
            // SAFETY: the program asserts that the function has this signature, and the values were made for it.
            unsafe { frame.call(&self.signature, &self.passing, self.function as *const c_void, &memory, self.owned, &self.label) }
        })
    }
}
