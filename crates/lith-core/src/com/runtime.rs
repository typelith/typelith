//! References to objects, and the calls of their methods.
//!
//! Every thread that calls Windows belongs to an apartment. The threads of the program and of its pool are in the one that all such threads
//! share. The other one is a thread of ours with a message loop, for what wants to belong to one such thread. Most objects of the Windows
//! Runtime are agile and can be used in both; any other is used and released only where it came from.
use super::metadata::{self, Maker};
use super::shape::{shape, Argument, Given, Method, Shape, Way};
use super::types::{Scalar, Signature, Type};
use super::value::{self, boxed, convert, Block, Frame};
use super::{implement, Entry, Fail, Interface as Com, Kind, Operation, Result, Value};
use crate::seat::inside;
use super::call::{self, Arg};
use super::sta::StaQueue;
use super::abi::{Guid, IID_IAGILE_OBJECT};
use super::sys;
use parking_lot::Mutex;
use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::sync::{Arc, OnceLock};
use windows_core::{IUnknown, Interface, HRESULT, HSTRING};
use windows_sys::Win32::System::Com::{CoCreateInstance, CoGetContextToken};

pub(super) const CANCELLED: i32 = super::abi::HRESULT_ERROR_CANCELLED;

/// What Windows says of a failure, with the words of whoever failed if there are any.
pub(super) fn failed(code: i32) -> Fail { Fail::Result(code, windows_core::Error::from(HRESULT(code)).message()) }
fn ready() -> Result<()> { sys::enter_apartment().map_err(failed) }
/// The apartment of this thread.
fn apartment() -> Result<usize> {
    let mut token = 0;
    // SAFETY: a place for the token.
    let code = unsafe { CoGetContextToken(&mut token) };
    if code < 0 { Err(failed(code)) } else { Ok(token) }
}

struct Main { queue: StaQueue, apartment: usize }
/// The thread with the message loop. It is there once somebody needs it, until the process ends.
fn main() -> Result<&'static Main> {
    static MAIN: Mutex<Option<&'static Main>> = Mutex::new(None);
    let mut main = MAIN.lock();
    if let Some(main) = *main { return Ok(main) }
    let none = |e: &dyn std::fmt::Display| Fail::Missing(format!("There is no thread with a message loop: {e}"));
    let queue = StaQueue::start("lith-windows").map_err(|e| none(&e))?;
    let (say, said) = std::sync::mpsc::channel();
    queue.post(Box::new(move || drop(say.send(apartment())))).map_err(|_| none(&"it has ended"))?;
    let apartment = said.recv().map_err(|e| none(&e))??;
    Ok(main.insert(Box::leak(Box::new(Main { queue, apartment }))))
}
pub fn on_main(job: impl FnOnce() + Send + 'static) -> Result<()> {
    main()?.queue.post(Box::new(job)).map_err(|_| Fail::Missing("The thread with the message loop has ended".into()))
}

struct Held {
    object: ManuallyDrop<IUnknown>,
    /// The apartment that it belongs to. None: it is agile.
    home: Option<usize>,
}
// SAFETY: an object that is not agile is used and released only in its own apartment: `Reference::here` and `drop` see to it.
unsafe impl Send for Held {}
// SAFETY: as above; an agile object may be called from several threads at once.
unsafe impl Sync for Held {}
impl Drop for Held {
    fn drop(&mut self) {
        // SAFETY: taken once, and `self` is not used after.
        let object = unsafe { ManuallyDrop::take(&mut self.object) };
        let Some(home) = self.home.filter(|h| !apartment().is_ok_and(|a| a == *h)) else { return drop(object) };
        let object = Away(object);
        let release = move || {
            let all = object;
            drop(all.0);
        };
        if main().is_ok_and(|m| m.apartment == home) {
            drop(on_main(release));
        } else {
            // the apartment that all other threads share: any of them will do
            drop(std::thread::Builder::new().spawn(move || if ready().is_ok() { release() }));
        }
    }
}
struct Away(IUnknown);
// SAFETY: it is only carried to the apartment that it belongs to.
unsafe impl Send for Away {}

/// An object that the program or a value on its way holds.
#[derive(Clone)]
pub struct Reference(Arc<Held>);
impl std::fmt::Debug for Reference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "Reference({:#x})", self.address()) }
}
impl Reference {
    pub(super) fn new(object: IUnknown) -> Result<Reference> {
        // SAFETY: a live object.
        let agile = unsafe { query(&object, &IID_IAGILE_OBJECT) }.is_ok();
        let home = if agile { None } else { Some(apartment()?) };
        Ok(Reference(Arc::new(Held { object: ManuallyDrop::new(object), home })))
    }
    /// The object at an address that a function gave, or nothing for 0. With `owned` the reference of the caller comes with it. `of` is an
    /// interface that it has to have.
    pub fn at(address: u64, owned: bool, of: &Type) -> Result<Option<Reference>> {
        ready()?;
        // SAFETY: the program says that an object is there, as with every address that it gives to a function.
        unsafe { value::object(address, owned) }.map(Reference::new).transpose()?.map(|o| o.interface(of)).transpose()
    }
    /// The object for a value, of a type.
    pub fn make(of: &Type, value: &Value) -> Result<Reference> {
        ready()?;
        let t = shape(of)?;
        match (&*t, value) {
            (Shape::Items { .. }, Value::List(items)) => implement::collection(of, items.clone()),
            (Shape::Pair { .. }, Value::List(items)) => implement::pair(of, items.clone()),
            (Shape::Scalar(_) | Shape::Text | Shape::Guid | Shape::Struct { .. } | Shape::Enum { .. }, _) => boxed(of, value),
            (_, Value::Object(o)) => o.interface(of),
            _ => Err(Fail::Type(format!("There is no object for a value of the type {of}"))),
        }
    }
    fn here(&self) -> Result<&IUnknown> {
        let Some(home) = self.0.home else { return Ok(&self.0.object) };
        let now = apartment()?;
        if now == home { return Ok(&self.0.object) }
        let text = if main().is_ok_and(|m| m.apartment == home) { "came from a call with thread: \"main\", and can be used only in such calls" }
            else if main().is_ok_and(|m| m.apartment == now) { "came from a call without thread: \"main\", and cannot be used in one" }
            else { "belongs to another thread" };
        Err(Fail::Type(format!("The object is not agile. It {text}")))
    }
    /// The interface of this identifier, if the object has it.
    pub(super) fn query(&self, id: &Guid) -> Result<Option<IUnknown>> {
        // SAFETY: a live object, in its apartment.
        match unsafe { query(self.here()?, id) } {
            Ok(o) => Ok(Some(o)),
            Err(super::abi::E_NOINTERFACE) => Ok(None),
            Err(code) => Err(failed(code)),
        }
    }
    /// The same object, as the interface itself.
    fn interface(&self, of: &Type) -> Result<Reference> {
        let found = self.query(&metadata::id(of)?)?.ok_or_else(|| Fail::Type(format!("The object is no {of}")))?;
        Ok(Reference(Arc::new(Held { object: ManuallyDrop::new(found), home: self.0.home })))
    }
    /// The object as a value of a type.
    pub fn convert(&self, of: &Type) -> Result<Value> {
        let t = shape(of)?;
        // a value is asked for what it stands for
        match &*t {
            Shape::Scalar(_) | Shape::Text | Shape::Guid | Shape::Struct { .. } | Shape::Enum { .. } => {
                let of = Type::Generic("Windows.Foundation.IReference".into(), vec![Arc::new(of.clone())]);
                convert(&*shape(&of)?, self)
            }
            _ => convert(&t, self),
        }
    }
    pub fn address(&self) -> u64 { self.0.object.as_raw() as u64 }
    pub fn is_same(&self, other: &Reference) -> Result<bool> {
        let id = super::abi::IID_IUNKNOWN;
        Ok(self.query(&id)?.map(|o| o.as_raw()) == other.query(&id)?.map(|o| o.as_raw()))
    }
    /// The name of its class, or nothing when it does not say.
    pub fn class_name(&self) -> Result<String> {
        let Some(object) = self.query(&super::abi::IID_IINSPECTABLE)? else { return Ok(String::new()) };
        let mut name = HSTRING::new();
        // SAFETY: GetRuntimeClassName, with a place for a string.
        unsafe { entry(&object, 4, &[Arg::Int(&raw mut name as u64)]) }?;
        Ok(name.to_string_lossy())
    }
    /// What its `ToString` says.
    pub fn text(&self) -> Result<Option<Vec<u16>>> {
        let t = Type::Named("Windows.Foundation.IStringable".into());
        if self.query(&metadata::id(&t)?)?.is_none() { return Ok(None) }
        Ok(match exact(&t, "ToString", self, &[])?.pop() { Some(Value::Text(t)) => Some(t), _ => None })
    }
}
/// # Safety
/// The object may be used on this thread.
unsafe fn query(object: &IUnknown, id: &Guid) -> std::result::Result<IUnknown, i32> {
    let mut found = std::ptr::null_mut();
    // SAFETY: by the caller; a `Guid` is laid out as that of Windows.
    unsafe {
        let code = object.query(std::ptr::from_ref(id).cast(), &mut found).0;
        if code < 0 || found.is_null() { Err(if code < 0 { code } else { super::abi::E_NOINTERFACE }) } else { Ok(IUnknown::from_raw(found)) }
    }
}

/// Calls an entry that returns an HRESULT.
///
/// # Safety
/// The entry must take these arguments, and every address among them must be right for it.
pub(super) unsafe fn entry(object: &IUnknown, slot: usize, arguments: &[Arg]) -> Result<()> {
    // SAFETY: by the caller.
    let code = unsafe { call::call(call::slot(object.as_raw(), slot), object.as_raw(), arguments) }.map_err(|e| Fail::Type(e.into()))?;
    if code < 0 { Err(failed(code)) } else { Ok(()) }
}

/// What there is to read after a call.
enum After<'m> {
    Value(&'m Shape, Vec<u64>),
    Array(&'m Shape, Box<(u32, *mut c_void)>),
    Items(&'m Shape, Vec<u8>, usize),
    Nothing,
}
fn room(shape: &Shape) -> Vec<u64> { vec![0; shape.size().div_ceil(8).max(1)] }
fn as_bytes(words: &[u64]) -> &[u8] {
    // SAFETY: every byte of a word is a byte, and the slice keeps the borrow.
    unsafe { std::slice::from_raw_parts(words.as_ptr().cast(), words.len() * 8) }
}
fn as_bytes_mut(words: &mut [u64]) -> &mut [u8] {
    // SAFETY: as above; every byte is valid in a word.
    unsafe { std::slice::from_raw_parts_mut(words.as_mut_ptr().cast(), words.len() * 8) }
}

impl Method {
    /// Calls it for an object, which must have the interface `self.id`. The result comes first, and then what was written through each
    /// argument that is a pointer for that, an array of the Windows Runtime, or the bytes that were given for an address.
    ///
    /// # Safety
    /// `this` must be that interface. For an entry of classic COM the declaration must be right.
    pub(super) unsafe fn call(&self, this: &IUnknown, values: &[Value], composes: bool) -> Result<Vec<Value>> {
        if values.len() != self.arguments.len() { return Err(Fail::Type(format!("{} takes {} arguments, got {}", self.label, self.arguments.len(), values.len()))) }
        let (mut frame, mut args, mut keep, mut after) = (Frame::default(), Vec::new(), Vec::new(), Vec::new());
        // what an address leads to, until the call is over
        let (mut values_kept, mut items_kept) = (Vec::new(), Vec::new());
        for (i, (Argument { shape, way }, v)) in self.arguments.iter().zip(values).enumerate() {
            let what = || format!("Argument {} of {}", i + 1, self.label);
            match way {
                Way::Value => {
                    if let (Shape::Pointer, Value::Bytes(b)) = (&**shape, v) {
                        let mut b = b.clone();
                        args.push(Arg::Int(b.as_mut_ptr() as u64));
                        let count = b.len();
                        after.push(After::Items(&BYTE, b, count));
                        continue;
                    }
                    let mut to = room(shape);
                    let to = &mut as_bytes_mut(&mut to)[..shape.size()];
                    frame.write(shape, v, to, &what)?;
                    match shape.machine() {
                        super::callee::Machine::Word => args.push(Arg::Int(value::word(to))),
                        super::callee::Machine::Float => args.push(Arg::Float(value::word(to))),
                        super::callee::Machine::Struct(_, leaves) => {
                            let group = call::struct_args(call::HOST, to, &leaves, &mut keep).map_err(|e| Fail::Type(e.into()))?;
                            call::assign(call::HOST, &mut args, group, to);
                        }
                    }
                }
                Way::Reference if matches!(v, Value::Null) => args.push(Arg::Int(0)),
                Way::Reference | Way::Out => {
                    let mut to = room(shape);
                    match (way, v) {
                        (Way::Out, Value::List(items)) => if let Some(v) = items.first() { frame.write(shape, v, &mut as_bytes_mut(&mut to)[..shape.size()], &what)? },
                        (Way::Out, _) => {}
                        _ => frame.write(shape, v, &mut as_bytes_mut(&mut to)[..shape.size()], &what)?,
                    }
                    args.push(Arg::Int(to.as_mut_ptr() as u64));
                    if matches!(way, Way::Out) { after.push(After::Value(shape, to)) } else { values_kept.push(to) }
                }
                Way::Made => {
                    let mut made = Box::new((0, std::ptr::null_mut()));
                    args.extend([Arg::Int(&raw mut made.0 as u64), Arg::Int(&raw mut made.1 as u64)]);
                    after.push(After::Array(shape, made));
                }
                Way::Items { .. } if matches!(v, Value::Null) => {
                    args.push(Arg::Int(0));
                    if matches!(way, Way::Items { fill: true, .. }) { after.push(After::Nothing) }
                }
                Way::Array { fill } | Way::Items { fill, .. } => {
                    let (count, mut items) = if *fill && !matches!(&**shape, Shape::Scalar(_) | Shape::Enum { .. }) {
                        // the callee writes over what is there, and would not release it
                        let count = if let Value::List(items) = v { items.len() } else { 0 };
                        (count, vec![0; count * shape.size()])
                    } else { value::write_items(&mut frame, shape, v, &what)? };
                    if let Way::Items { count: Some(n), .. } = way {
                        let said = match values[*n] { Value::Number(n) => n as u64, Value::Long(n) => n as u64, _ => 0 };
                        if said > count as u64 { return Err(Fail::Type(format!("{} has {count} items, and argument {} says {said}", what(), n + 1))) }
                    } else if matches!(way, Way::Array { .. }) { args.push(Arg::Int(count as u64)) }
                    args.push(Arg::Int(items.as_mut_ptr() as u64));
                    match (fill, way) {
                        (true, _) => after.push(After::Items(shape, items, count)),
                        (false, Way::Array { .. }) => {
                            items_kept.push(items);
                            after.push(After::Nothing);
                        }
                        _ => items_kept.push(items),
                    }
                }
            }
        }
        let mut inner = 0u64;
        if composes { args.extend([Arg::Int(0), Arg::Int(&raw mut inner as u64)]) }
        let mut result = match &self.result {
            Given::Value(t) => {
                let mut to = room(t);
                args.push(Arg::Int(to.as_mut_ptr() as u64));
                Some(After::Value(t, to))
            }
            Given::Array(t) => {
                let mut made = Box::new((0, std::ptr::null_mut()));
                args.extend([Arg::Int(&raw mut made.0 as u64), Arg::Int(&raw mut made.1 as u64)]);
                Some(After::Array(t, made))
            }
            _ => None,
        };
        // SAFETY: by the caller; `frame`, `keep`, `after` and the two that are kept have what the addresses lead to.
        let word = unsafe { call::call_word(call::slot(this.as_raw(), self.slot), this.as_raw(), &args) }.map_err(|e| Fail::Type(e.into()))?;
        drop((values_kept, items_kept));
        // SAFETY: null, or an object that is ours.
        drop(unsafe { value::object(inner, true) });
        let mut all = Vec::with_capacity(after.len() + 1);
        match &self.result {
            Given::Direct(t) if t.size() == 0 => {}
            // SAFETY: the register has the result; what an object or a text in it needs is ours.
            Given::Direct(t) => all.push(unsafe { value::read(t, &word.to_le_bytes(), true) }),
            _ if (word as i32) < 0 => return Err(failed(word as i32)),
            _ => {}
        }
        for a in result.take().into_iter().chain(after) {
            // SAFETY: the callee succeeded, so it has written a value of this type, or as many as it says, and they are ours.
            all.push(unsafe {
                match a {
                    After::Value(t, from) => value::read(t, &as_bytes(&from)[..t.size()], true),
                    After::Array(t, made) => {
                        let _free = Block::taken(made.1);
                        value::read_items(t, made.1.cast(), if made.1.is_null() { 0 } else { made.0 as usize }, true)
                    }
                    After::Items(t, from, count) => value::read_items(t, from.as_ptr(), count, true),
                    After::Nothing => Ok(Value::Null),
                }
            });
        }
        all.into_iter().collect()
    }
}
static BYTE: Shape = Shape::Scalar(Scalar::UInt8);

enum Target {
    Object,
    /// An interface of the class itself, which is kept when it is agile
    Factory(Arc<str>, OnceLock<Reference>),
    /// The constructor without arguments
    Activate(Arc<str>),
}
/// A method with the signature that the program declared.
pub struct Member { label: Arc<str>, method: Option<Method>, target: Target, composes: bool }

fn labelled(owner: &Type, name: &str) -> Arc<str> {
    if name.is_empty() { format!("new {owner}").into() } else { format!("{owner}.{name}").into() }
}
fn activation(class: &str, id: &Guid) -> Result<IUnknown> {
    let (name, mut found) = (HSTRING::from(class), std::ptr::null_mut());
    // SAFETY: a live string, which is a pointer, an identifier, and a place for an object.
    unsafe {
        let code = sys::RoGetActivationFactory(std::mem::transmute_copy(&name), id, &mut found);
        if code < 0 { Err(failed(code)) } else { Ok(IUnknown::from_raw(found)) }
    }
}
impl Member {
    /// A method by the name that the metadata has, such as `get_Host`. A constructor has none.
    pub fn named(owner: &Type, name: &str, signature: &Signature, kind: Kind) -> Result<Member> {
        ready()?;
        let label = labelled(owner, name);
        if kind == Kind::Method {
            let found = if let Type::Delegate(name, _) = owner { metadata::of_delegate(name, signature, true)? } else { metadata::of_object(owner, name, signature, &label)? };
            let method = Method::of(&found, Some(signature), label.clone())?;
            return Ok(Member { label, method: Some(method), target: Target::Object, composes: false });
        }
        let Type::Named(class) = owner else { return Err(Fail::Type(format!("{owner} is no class"))) };
        Ok(match metadata::of_class(class, name, signature, kind, &label)? {
            Maker::Activate => Member { label, method: None, target: Target::Activate(class.clone()), composes: false },
            Maker::Factory(found) => {
                let composes = found.composes;
                Member { method: Some(Method::of(&found, Some(signature), label.clone())?), label, target: Target::Factory(class.clone(), OnceLock::new()), composes }
            }
        })
    }
    pub fn entry(e: &Entry) -> Result<Member> {
        ready()?;
        let label: Arc<str> = format!("entry {} of {}", e.slot, e.interface.name).into();
        Ok(Member { method: Some(Method::entry(e, label.clone())?), label, target: Target::Object, composes: false })
    }
    /// The object comes first, when the method belongs to one.
    pub fn call(&self, values: &[Value]) -> Result<Vec<Value>> {
        ready()?;
        let _inside = inside(&self.label);
        let Some(m) = &self.method else {
            let Target::Activate(class) = &self.target else { unreachable!("only an activation has no method") };
            let (name, mut made) = (HSTRING::from(&**class), std::ptr::null_mut());
            // SAFETY: a live string, which is a pointer, and a place for an object, which is ours then.
            return unsafe {
                let code = sys::RoActivateInstance(std::mem::transmute_copy(&name), &mut made);
                if code < 0 { Err(failed(code)) } else { Ok(vec![Value::Object(Reference::new(IUnknown::from_raw(made))?)]) }
            };
        };
        let (this, values) = match &self.target {
            Target::Factory(class, kept) => {
                let known = match kept.get() {
                    Some(k) => k.clone(),
                    None => {
                        let new = Reference::new(activation(class, &m.id)?)?;
                        if new.0.home.is_none() { let _ = kept.set(new.clone()); }
                        new
                    }
                };
                // it was asked for with this identifier
                ((*known.0.object).clone(), values)
            }
            _ => {
                let Some((Value::Object(o), rest)) = values.split_first() else { return Err(Fail::Type(format!("{} needs an object", self.label))) };
                (o.query(&m.id)?.ok_or_else(|| Fail::Type(format!("The object has no {}: it is {}", self.label, kind_of(o))))?, rest)
            }
        };
        // SAFETY: the object has this interface. Its methods were compared with the metadata, or the program says what they are.
        unsafe { m.call(&this, values, self.composes) }
    }
}
fn kind_of(o: &Reference) -> String {
    o.class_name().ok().filter(|n| !n.is_empty()).map_or_else(|| "of another interface".into(), |n| format!("a {n}"))
}
/// A method of `object` with the signature that the metadata has.
pub(super) fn exact(owner: &Type, name: &str, object: &Reference, values: &[Value]) -> Result<Vec<Value>> {
    let m = Method::of(&metadata::exactly(owner, name)?, None, labelled(owner, name))?;
    let this = object.query(&m.id)?.ok_or_else(|| Fail::Type(format!("The object is no {owner}")))?;
    // SAFETY: the interface, and the signature that it has.
    unsafe { m.call(&this, values, false) }
}
/// A method of a class itself. Its one argument, if it has any, has the type that the name says.
pub(super) fn fixed(class: &str, name: &str, values: &[Value]) -> Result<Vec<Value>> {
    ready()?;
    let m = Method::of(&metadata::only_static(class, name)?, None, labelled(&Type::Named(class.into()), name))?;
    // SAFETY: as in `exact`.
    unsafe { m.call(&activation(class, &m.id)?, values, false) }
}
pub fn exists(t: &Type) -> bool { ready().is_ok() && metadata::exists(t) }

/// An object of a class of classic COM. `context`: the numbers of `CLSCTX`.
pub fn create(class: &str, context: u32, of: &Com) -> Result<Reference> {
    ready()?;
    let id = Guid::parse(class).ok_or_else(|| Fail::Type(format!("{class} is no identifier of a class")))?;
    let (own, mut made) = (of.ids.first().copied().unwrap_or(super::abi::IID_IUNKNOWN), std::ptr::null_mut());
    // SAFETY: two identifiers and a place for an object, which is ours then.
    unsafe {
        let code = CoCreateInstance((&raw const id).cast(), std::ptr::null_mut(), context, (&raw const own).cast(), &mut made);
        if code == super::abi::E_NOINTERFACE { return Err(Fail::Type(format!("An object of the class {id} is no {}", of.name))) }
        if code < 0 { return Err(failed(code)) }
        Reference::new(IUnknown::from_raw(made))
    }
}

// ---- Operations that end later

/// The end of an operation: its result, or why there is none.
pub type Done = Box<dyn FnOnce(Result<Vec<Value>>) + Send>;
/// Runs `ask` where the operation can be asked: with `main` on the thread with the message loop, as the call that gave it, else here, or on
/// a thread of the apartment that the operation belongs to when this one is in another.
fn ask(operation: &Reference, main: bool, done: Done, ask: impl FnOnce(Done) + Send + 'static) {
    let other = || -> Result<bool> {
        ready()?;
        Ok(match operation.0.home { Some(home) => home != apartment()?, None => false })
    };
    if main {
        // without that thread `done` is dropped, which its owner hears of
        drop(on_main(move || ask(done)));
    } else {
        match other() {
            Err(e) => done(Err(e)),
            Ok(false) => ask(done),
            Ok(true) => drop(std::thread::Builder::new().spawn(move || match ready() { Ok(()) => ask(done), Err(e) => done(Err(e)) })),
        }
    }
}
/// Has `done` called when the operation ends, on any thread, or when it cannot be waited for.
pub fn finish(operation: &Reference, t: &Operation, main: bool, done: Done) {
    let (o, t) = (operation.clone(), t.clone());
    ask(operation, main, done, move |done| {
        let done = Arc::new(Mutex::new(Some(done)));
        if let Err(e) = complete(&o, &t, done.clone()) {
            let done = done.lock().take();
            if let Some(done) = done { done(Err(e)) }
        }
    });
}
fn complete(operation: &Reference, t: &Operation, done: Arc<Mutex<Option<Done>>>) -> Result<()> {
    let handler = metadata::exactly(t, "put_Completed")?.parameters.pop().ok_or_else(|| Fail::Type(format!("{t} is no operation")))?.0;
    let own = t.clone();
    let completed = implement::delegate(&handler, move |mut values| {
        let status = match values.pop() { Some(Value::Number(n)) => n as i32, _ => 3 };
        let result = match values.pop() {
            Some(Value::Object(_)) if status == 2 => Err(failed(CANCELLED)),
            // one that failed says why when it is asked for its result
            Some(Value::Object(o)) => exact(&own, "GetResults", &o, &[]).and_then(|v| if status == 1 { Ok(v) } else { Err(failed(super::abi::E_FAIL)) }),
            _ => Err(failed(super::abi::E_POINTER)),
        };
        let done = done.lock().take();
        if let Some(done) = done { done(result) }
        Ok(Vec::new())
    })?;
    exact(t, "put_Completed", operation, &[Value::Object(completed)]).map(drop)
}
/// Has the operation call `handler` while it goes on. `done` is called once it knows.
pub fn progress(operation: &Reference, t: &Operation, handler: Reference, main: bool, done: Done) {
    let (o, t) = (operation.clone(), t.clone());
    ask(operation, main, done, move |done| done(exact(&t, "put_Progress", &o, &[Value::Object(handler)])));
}
pub fn cancel(operation: &Reference, main: bool, done: Done) {
    let o = operation.clone();
    ask(operation, main, done, move |done| done(exact(&Type::Named("Windows.Foundation.IAsyncInfo".into()), "Cancel", &o, &[])));
}

#[cfg(test)]
mod tests;
