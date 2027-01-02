//! Objective-C calls the program: blocks, objects that implement a protocol, and classes that extend another one.
//!
//! Each of them is a block of ours in the end, because `imp_implementationWithBlock` makes a method of one. A block knows the number of its
//! functions in [`REGISTRY`]; that of a method may find it in its object. A call on the thread of the program runs at once: that
//! thread is inside a call to Objective-C. On any other thread the caller waits for the program, and never longer than the method
//! says, because the thread of the program may itself wait for that caller.
//!
//! No exception leaves a function of the program, neither one of its own nor one of Objective-C: the frames below it belong to the
//! system and may not expect one. So a caller that gets no answer gets the value of `otherwise`, or else zero, and the reason is printed.
//!
//! block2 makes blocks of closures whose type is known to the compiler, which these are not, so the block is built here, by the
//! layout that is part of the ABI of every system of Apple.
use super::abi::{Head, Memory, Passing, Registers, Returned};
use super::runtime::{counted, foundation, passing, protected, selector_named, unmanaged, Class, Known, Protocol, Reference};
use super::types::{Family, Object, Signature, Type};
use super::value::{self, Frame};
use super::{Asked, Fail, Function, Program, Result, Value};
use crate::seat::Seat;
use objc2::ffi;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::ffi::{c_void, CStr, CString};
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// How a method answers that the program does not answer.
struct Patience { limit: Option<Duration>, otherwise: Option<Value> }
struct Functions { program: Arc<dyn Program>, seat: Arc<Seat>, methods: Vec<Patience> }
#[derive(Default)]
struct Registry { last: u64, entries: Option<HashMap<u64, Arc<Functions>>> }
static REGISTRY: Mutex<Registry> = Mutex::new(Registry { last: 0, entries: None });

fn register(program: Arc<dyn Program>, methods: Vec<Patience>) -> u64 {
    let mut r = REGISTRY.lock();
    r.last += 1;
    let id = r.last;
    r.entries.get_or_insert_default().insert(id, Arc::new(Functions { program, seat: Seat::of_functions(), methods }));
    id
}
fn functions(id: u64) -> Option<Arc<Functions>> {
    REGISTRY.lock().entries.as_ref().and_then(|e| e.get(&id).cloned())
}
/// The functions are not called any more.
pub fn forget(id: u64) {
    let entry = REGISTRY.lock().entries.as_mut().and_then(|e| e.remove(&id));
    drop(entry); // outside the lock: what it holds may have objects to release
}
/// The program has ended.
pub fn forget_all(program: &Arc<dyn Program>) {
    let gone: Vec<_> = {
        let mut r = REGISTRY.lock();
        r.entries.iter_mut().flat_map(|all| all.extract_if(|_, f| Arc::ptr_eq(&f.program, program))).collect()
    };
    drop(gone);
}
fn collected(id: u64) {
    if let Some(f) = functions(id) {
        forget(id);
        f.program.collected(id);
    }
}

// ---- Blocks

/// What a block of ours is for.
struct Target {
    /// None: the object has the number, in the instance variable [`NUMBER`].
    id: Option<u64>,
    /// The number of the function.
    index: u32,
    /// The first argument is the object, and its class is one that the program extends: the function gets it.
    method: bool,
    extends: bool,
    signature: Signature,
    passing: Passing,
    /// The caller gets the result with a reference.
    owned: bool,
    label: Arc<str>,
}
#[repr(C)]
struct Block {
    head: Head,
    /// From `Arc::into_raw`: the block has a share of it
    target: *const Target,
}
#[repr(C)]
struct Descriptor {
    reserved: usize,
    size: usize,
    copy: unsafe extern "C" fn(*mut Block, *const Block),
    dispose: unsafe extern "C" fn(*mut Block),
    signature: *const std::ffi::c_char,
}
// SAFETY: nothing in it changes.
unsafe impl Sync for Descriptor {}
// SAFETY: as above.
unsafe impl Send for Descriptor {}

/// A descriptor has to live as long as any of its blocks, so there is one for each signature, for ever.
fn descriptor(signature: String) -> &'static Descriptor {
    static ALL: Mutex<Option<HashMap<String, &'static Descriptor>>> = Mutex::new(None);
    /// # Safety
    /// The runtime calls it for a copy of a block of this descriptor, which has the bytes of `from` already.
    unsafe extern "C" fn copy(_to: *mut Block, from: *const Block) {
        // SAFETY: by the caller.
        unsafe { Arc::increment_strong_count((*from).target) }
    }
    /// # Safety
    /// The runtime calls it once for a copy, before its memory goes.
    unsafe extern "C" fn dispose(block: *mut Block) {
        // SAFETY: by the caller.
        let target = unsafe { Arc::from_raw((*block).target) };
        if let Some(id) = target.id { collected(id) }
    }
    ALL.lock().get_or_insert_default().entry(signature).or_insert_with_key(|signature| {
        let text = CString::new(signature.as_str()).expect("an encoding has no zero").into_raw();
        Box::leak(Box::new(Descriptor { reserved: 0, size: size_of::<Block>(), copy, dispose, signature: text }))
    })
}
/// `hidden`: the encodings of what comes before the arguments.
fn make(target: Target, hidden: &str) -> Reference {
    unsafe extern "C" {
        static _NSConcreteStackBlock: [*const c_void; 32];
    }
    const COPIES: i32 = 1 << 25;
    /// Together with the signature: the caller gives the memory for the result
    const IN_MEMORY: i32 = 1 << 29;
    const SIGNATURE: i32 = 1 << 30;
    let flags = COPIES | SIGNATURE | if target.passing.returns_in_memory() { IN_MEMORY } else { 0 };
    let (invoke, descriptor) = (target.passing.entry(), descriptor(target.signature.encoding(hidden)));
    let head = Head { isa: (&raw const _NSConcreteStackBlock).cast(), flags, reserved: 0, invoke, descriptor: std::ptr::from_ref(descriptor).cast(), handler: called };
    let target = Arc::new(target);
    let block = Block { head, target: Arc::as_ptr(&target) };
    // SAFETY: a block on the stack, of which this is a copy with a share of `target`.
    unsafe { Reference::block((&raw const block).cast_mut().cast()) }.expect("a copy of a block is no nil")
}

/// A block for a function, and the number of the function.
pub fn block(program: Arc<dyn Program>, f: Function) -> Result<(u64, Reference)> {
    foundation();
    let label: Arc<str> = "a block".into();
    let passing = callback_passing(&f.signature, 1, &label)?;
    let id = register(program, vec![Patience { limit: f.patience, otherwise: f.otherwise }]);
    let target = Target { id: Some(id), index: 0, method: false, extends: false, signature: f.signature, passing, owned: false, label };
    Ok((id, make(target, "@?")))
}
fn callback_passing(signature: &Signature, hidden: usize, label: &str) -> Result<Passing> {
    let passing = passing(signature, hidden, label)?;
    passing.refused_as_callback().map_or(Ok(passing), |why| Err(Fail::Type(format!("{label} cannot have a function: {why}"))))
}

// ---- Classes

/// The instance variable of an object that implements protocols, with the number of its functions.
const NUMBER: &CStr = c"lithFunctions";

/// # Safety
/// `object` must be one of a class that has [`NUMBER`].
unsafe fn number(object: *mut AnyObject) -> *mut u64 {
    // SAFETY: by the caller.
    unsafe {
        let variable = ffi::class_getInstanceVariable(ffi::object_getClass(object), NUMBER.as_ptr());
        object.byte_offset(ffi::ivar_getOffset(variable)).cast()
    }
}

struct Method { selector: Sel, encoding: CString, target: Target }

/// Compares the functions with what the runtime knows, and makes the methods of them. `id`: see [`Target`].
fn methods(owner: &str, parent: &AnyClass, extends: bool, protocols: &[Protocol], functions: &[Function], id: Option<u64>) -> Result<Vec<Method>> {
    functions.iter().enumerate().map(|(index, f)| {
        let (label, selector): (Arc<str>, _) = (format!("-[{owner} {}]", f.selector).into(), selector_named(&f.selector)?);
        let (colons, family) = (f.selector.matches(':').count(), Family::of(&f.selector));
        if colons != f.signature.arguments.len() {
            return Err(Fail::Type(format!("{label} takes {colons} arguments, one for each colon, and is declared with {}", f.signature.arguments.len())));
        }
        if unmanaged(&f.selector) || matches!(family, Family::Alloc | Family::Init) {
            return Err(Fail::Type(format!("{label} cannot have a function: making and releasing objects is not for programs")));
        }
        let known = protocols.iter().find_map(|p| p.method(selector)).map(|(text, _)| text).or_else(|| parent.instance_method(selector).map(|m| {
            // SAFETY: a live method, to which the text belongs.
            unsafe { CStr::from_ptr(ffi::method_getTypeEncoding(m)) }.to_string_lossy().into_owned()
        }));
        match &known {
            Some(text) => Known::parse(text, 2).ok_or_else(|| Fail::Type(format!("{label} has a signature that is not supported: {text}")))?.check(&label, &f.signature)?,
            // a class can have new methods, which a target and its action need
            None if extends => {}
            None => return Err(Fail::Type(format!("{owner} has no method {}", f.selector))),
        }
        let encoding = CString::new(known.unwrap_or_else(|| f.signature.encoding("@:"))).expect("an encoding has no zero");
        let owned = family == Family::Owned && counted(&f.signature.result);
        let target = Target { id, index: index as u32, method: true, extends, signature: f.signature.clone(), passing: callback_passing(&f.signature, 2, &label)?, owned, label };
        Ok(Method { selector, encoding, target })
    }).collect()
}
/// A new class. Classes stay for ever: nobody knows when the last object and the last user of one is gone.
fn define(name: &str, parent: &'static AnyClass, protocols: &[Protocol], methods: Vec<Method>, numbered: bool) -> Result<&'static AnyClass> {
    let text = CString::new(name).map_err(|_| Fail::Type(format!("{name:?} is no name of a class")))?;
    // SAFETY: a live class; the new one is registered below before anybody else has it, and its methods have the ABI of their encodings.
    unsafe {
        let class = ffi::objc_allocateClassPair(parent, text.as_ptr(), 0);
        if class.is_null() {
            return Err(Fail::Type(format!("There is a class {name} already")));
        }
        for p in protocols { let _ = ffi::class_addProtocol(class, p.protocol); }
        if numbered {
            let _ = ffi::class_addIvar(class, NUMBER.as_ptr(), 8, 3, c"Q".as_ptr());
            let dealloc: unsafe extern "C-unwind" fn(*mut AnyObject, Sel) = dealloc;
            let _ = ffi::class_addMethod(class, selector_named("dealloc")?, std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel), Imp>(dealloc), c"v@:".as_ptr());
        }
        for m in methods {
            // the method has a copy of the block, for as long as the class is there
            let block = make(m.target, "@?@");
            let _ = ffi::class_addMethod(class, m.selector, ffi::imp_implementationWithBlock(block.raw()), m.encoding.as_ptr());
        }
        ffi::objc_registerClassPair(class);
        Ok(&*class)
    }
}
/// # Safety
/// The runtime calls it for an object of a class that [`implement`] made, whose parent is NSObject.
unsafe extern "C-unwind" fn dealloc(object: *mut AnyObject, selector: Sel) {
    // SAFETY: by the caller; the class of NSObject is there, and its `dealloc` has this signature.
    unsafe {
        collected(*number(object));
        if let Some(m) = AnyClass::get(c"NSObject").and_then(|c| c.instance_method(selector)) {
            std::mem::transmute::<Imp, unsafe extern "C-unwind" fn(*mut AnyObject, Sel)>(m.implementation())(object, selector);
        }
    }
}
fn patience(functions: Vec<Function>) -> Vec<Patience> {
    functions.into_iter().map(|f| Patience { limit: f.patience, otherwise: f.otherwise }).collect()
}

/// An object that implements protocols with functions, and the number of the functions.
pub fn implement(program: Arc<dyn Program>, protocols: &[Protocol], functions: Vec<Function>) -> Result<(u64, Reference)> {
    // one class for one shape, so that a program can make any number of objects
    static CLASSES: Mutex<Option<HashMap<String, &'static AnyClass>>> = Mutex::new(None);
    let root = Class::find("NSObject")?;
    let owner = protocols.iter().map(|p| &*p.name).collect::<Vec<_>>().join(", ");
    let methods = methods(&owner, root.class, false, protocols, &functions, None)?;
    for p in protocols {
        for selector in p.required() {
            if !methods.iter().any(|m| m.selector == selector) && !root.class.responds_to(selector) {
                return Err(Fail::Type(format!("An object of {} has to have {}, for which there is no function", p.name, selector.name().to_string_lossy())));
            }
        }
    }
    let mut shape = owner.clone();
    // the types too: two functions can read one and the same argument in two ways
    for m in &methods { shape += &format!(" {} {:?}", m.selector.name().to_string_lossy(), m.target.signature); }
    let class = {
        let mut all = CLASSES.lock();
        let all = all.get_or_insert_default();
        match all.get(&shape) {
            Some(class) => *class,
            None => {
                let class = define(&format!("LithImplementation{}", all.len() + 1), root.class, protocols, methods, true)?;
                all.insert(shape, class);
                class
            }
        }
    };
    let id = register(program, patience(functions));
    protected(|| {
        // SAFETY: the class is one of ours, whose parent is NSObject.
        unsafe {
            let object: *mut AnyObject = objc2::msg_send![class, alloc];
            let object: *mut AnyObject = objc2::msg_send![object, init];
            *number(object) = id;
            Ok((id, Reference::owned(object).ok_or_else(|| Fail::Missing("There is no memory for an object".into()))?))
        }
    }).inspect_err(|_| forget(id))
}
/// A class that extends another one with functions, and the number of the functions.
pub fn extend(program: Arc<dyn Program>, parent: &Class, name: Option<&str>, protocols: &[Protocol], functions: Vec<Function>) -> Result<(u64, Class)> {
    static MADE: Mutex<u64> = Mutex::new(0);
    let name = name.map_or_else(|| {
        let mut made = MADE.lock();
        *made += 1;
        format!("Lith{}{}", parent.name, *made)
    }, str::to_owned);
    // the functions are known by their number before the class can be used
    let id = register(program, Vec::new());
    let made = methods(&parent.name, parent.class, true, protocols, &functions, Some(id)).and_then(|methods| {
        if let Some(f) = REGISTRY.lock().entries.as_mut().and_then(|e| e.get_mut(&id)).and_then(Arc::get_mut) {
            f.methods = patience(functions);
        }
        define(&name, parent.class, protocols, methods, false)
    });
    match made {
        Ok(class) => Ok((id, Class { class, name: name.into() })),
        Err(e) => {
            forget(id);
            Err(e)
        }
    }
}

// ---- Calls

/// What a function gave.
struct Given { result: Option<Value>, behind: Vec<Value>, fault: Option<Value> }

/// # Safety
/// `block` must be one of [`make`], called with its signature.
unsafe fn called(block: *const Head, r: &Registers) -> Returned {
    // SAFETY: by the caller; the one who calls a block holds it.
    let target = unsafe {
        let target = (*block.cast::<Block>()).target;
        Arc::increment_strong_count(target);
        Arc::from_raw(target)
    };
    let mut kept = Vec::new();
    let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // SAFETY: by the caller.
        protected(|| unsafe { target.answer(r, &mut kept) })
    }));
    let memory = match done {
        Ok(Ok(memory)) => memory,
        Ok(Err(fail)) => {
            let text = match fail {
                Fail::Exception(_, name, reason) => format!("{}: {}", String::from_utf16_lossy(&name), String::from_utf16_lossy(&reason)),
                Fail::Type(text) | Fail::Missing(text) => text,
                Fail::Error(_) => "an error".into(),
            };
            eprintln!("lith: objc: {} could not be answered, and its caller gets zero: {text}", target.label);
            vec![0; 16]
        }
        Err(_) => {
            eprintln!("lith: objc: panic in a call of {}, and its caller gets zero", target.label);
            vec![0; 16]
        }
    };
    for object in kept {
        // SAFETY: a live object. The caller may use it until its own pool ends, as with every result that is not its own.
        unsafe { ffi::objc_retainAutorelease(object.raw()) };
    }
    target.passing.returning(&memory)
}
impl Target {
    /// The result in memory. `kept`: the objects that the caller gets, except for a result that it owns.
    ///
    /// # Safety
    /// `r` must be from a call of this block that has not returned.
    unsafe fn answer(&self, r: &Registers, kept: &mut Vec<Reference>) -> Result<Memory> {
        // SAFETY: by the caller.
        let all = unsafe { self.passing.arguments(r) };
        let (object, arguments) = if self.method { (all[1][0] as *mut AnyObject, &all[2..]) } else { (std::ptr::null_mut(), &all[1..]) };
        // SAFETY: only the methods of `implement` have no number of their own, and their object has it.
        let id = self.id.unwrap_or_else(|| unsafe { *number(object) });
        let types = || self.signature.arguments.iter().zip(arguments);
        let mut frame = Frame::default();
        let given = match functions(id) {
            Some(f) => {
                let mut values = Vec::with_capacity(arguments.len() + 1);
                if self.extends {
                    // SAFETY: the live object whose method this is.
                    values.push(Value::Object(unsafe { Reference::retained(object) }.expect("a method has an object")));
                }
                for (i, (t, memory)) in types().enumerate().filter(|(_, (t, _))| !matches!(***t, Type::Error)) {
                    // SAFETY: by the caller, it is a value of this type.
                    values.push(unsafe { value::read(t, super::abi::bytes(memory), &|| format!("Argument {} of {}", i + 1, self.label))? });
                }
                self.ask(&f, id, values)?
            }
            None => {
                let then = if self.signature.result.is_void() { "" } else { ", and its caller gets zero" };
                eprintln!("lith: objc: {} was called after the program closed it{then}", self.label);
                Given { result: None, behind: Vec::new(), fault: None }
            }
        };
        let mut behind = given.behind.iter();
        for (t, memory) in types() {
            let address = memory[0];
            match &**t {
                Type::Out(_) if address == 0 => {}
                Type::Out(of) => if let Some(Value::List(items)) = behind.next() {
                    // nothing: the function did not set it
                    if let Some(v) = items.first() {
                        // SAFETY: by the caller, the pointer is that of a variable of this type.
                        unsafe { value::store(&mut frame, address, of, v, &|| format!("The value behind a pointer of {}", self.label))? }
                    }
                },
                Type::Error if address != 0 => if let Some(fault) = &given.fault {
                    let t = Type::Object(Object::Fault);
                    // SAFETY: as above.
                    unsafe { value::store(&mut frame, address, &t, fault, &|| format!("The error of {}", self.label))? }
                },
                _ => {}
            }
        }
        let Some(result) = &given.result else {
            kept.append(&mut frame.into_objects());
            return Ok(vec![0; 16]);
        };
        let memory = frame.write(&self.signature.result, result, &|| format!("The result of {}", self.label))?;
        let mut objects = frame.into_objects();
        if self.owned {
            if let Some(result) = objects.pop_if(|o| o.address() == memory[0]) {
                // SAFETY: a live object, of which the caller gets this reference.
                unsafe { ffi::objc_retain(result.raw()) };
            }
        }
        kept.append(&mut objects);
        Ok(memory)
    }

    fn ask(&self, f: &Functions, id: u64, values: Vec<Value>) -> Result<Given> {
        let Patience { limit, otherwise } = &f.methods[self.index as usize];
        let void = self.signature.result.is_void();
        let nothing = || Given { result: otherwise.clone(), behind: Vec::new(), fault: None };
        let (answer, answered) = mpsc::channel();
        let asked = Asked { id, method: self.index, values, answer };
        let given = |a: super::Answer| match a {
            Ok(mut all) => {
                let result = (!all.is_empty() && !void).then(|| all.remove(0));
                Given { result, behind: all, fault: None }
            }
            Err(fault) => Given { fault, ..nothing() },
        };
        let zero = || if void { "the caller goes on" } else if otherwise.is_some() { "the caller gets the value of otherwise" } else { "the caller gets zero" };
        if f.seat.is_current() {
            return Ok(match f.program.run(asked) {
                Ok(()) => answered.try_recv().map_or_else(|_| {
                    eprintln!("lith: objc: the program gave no answer to {}. Now {}.", self.label, zero());
                    nothing()
                }, given),
                // releasing an object can call one, with nobody above who could run it at once
                Err(asked) if void => {
                    f.program.post(asked);
                    nothing()
                }
                Err(_) => {
                    eprintln!("lith: objc: {} was called on the thread of the program while it was not inside a call to Objective-C. Now {}.", self.label, zero());
                    nothing()
                }
            });
        }
        f.program.post(asked);
        let Some(limit) = limit else { return Ok(nothing()) };
        Ok(match answered.recv_timeout(*limit) {
            Ok(a) => given(a),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                eprintln!("lith: objc: the program gave no answer to {}: it has ended. Now {}.", self.label, zero());
                nothing()
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let busy = f.seat.call().map_or_else(String::new, |call| format!("; its thread is inside {call}, which should have thread: \"pool\" if it waits for this"));
                eprintln!("lith: objc: the program did not answer {} within {} ms{busy}. Now {}.", self.label, limit.as_millis(), zero());
                nothing()
            }
        })
    }
}
