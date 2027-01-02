//! Calls from Objective-C to functions of the program.
use crate::calls::{ObjcClass, ObjcProtocols};
use crate::failure;
use crate::types::{signature, ObjcType, ObjcTypes};
use crate::values::{ObjcObject, ObjcValues};
use lith::{Error, Pinned, Port, Scope};
use lith_core::called;
use lith_core::objc::{callback, Call, Function, Program};
use std::sync::Arc;

/// Where the calls to this isolate arrive, each as a ticket.
#[lith::class]
#[repr(C)]
pub struct ObjcInbox {
    program: Arc<Program>,
}
impl Drop for ObjcInbox {
    fn drop(&mut self) {
        callback::forget_all(&self.program);
        self.program.end();
    }
}

/// Methods and how to answer for their functions.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ObjcFunctions {
    functions: Vec<Function>,
}
#[lith::methods]
impl ObjcFunctions {
    #[lith(constructor)]
    pub fn new() -> ObjcFunctions {
        ObjcFunctions::default()
    }
    /// `patience` is in milliseconds, and -1 for a caller that does not wait. `otherwise` has the result after that time, or nothing. A
    /// block has no selector.
    #[lith(receiver)]
    pub fn add(this: Pinned<ObjcFunctions>, scope: &mut Scope<'_>, selector: String, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>, patience: f64, otherwise: Pinned<ObjcValues>) -> lith::Result<()> {
        let signature = signature(scope, &parameters, &result)?;
        let otherwise = otherwise.get(scope)?.with_mut(scope, |v| v.one().ok())?;
        this.get(scope)?.with_mut(scope, |f| f.functions.push(Function { selector, signature, patience: called::patience(patience), otherwise }))
    }
}
impl ObjcFunctions {
    fn take(scope: &mut Scope<'_>, functions: &Pinned<ObjcFunctions>) -> lith::Result<Vec<Function>> {
        functions.get(scope)?.with_mut(scope, |f| std::mem::take(&mut f.functions))
    }
}

impl ObjcInbox {
    fn program(scope: &mut Scope<'_>, this: &Pinned<ObjcInbox>) -> lith::Result<Arc<Program>> {
        this.get(scope)?.with(scope, |i| i.program.clone())
    }
}
#[lith::methods]
impl ObjcInbox {
    pub fn open(scope: &mut Scope<'_>, receive: Port<u32>) -> lith::Result<ObjcInbox> {
        Ok(ObjcInbox { program: Program::open(scope, receive)? })
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        ObjcInbox::program(scope, &this)?.keep_running(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<ObjcCall> {
        self.program.take(ticket).map(|call| ObjcCall { call })
    }
    /// A block for the one function.
    #[lith(receiver)]
    pub fn block(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program = ObjcInbox::program(scope, &this)?;
        let function = ObjcFunctions::take(scope, &functions)?.pop().ok_or_else(|| Error::Message("lith: objc: a block needs a function".into()))?;
        callback::block(program, function).map(|(id, o)| ObjcHandler { id, object: Some(o), class: None }).map_err(failure)
    }
    /// An object that implements the protocols.
    #[lith(receiver)]
    pub fn implement(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, protocols: Pinned<ObjcProtocols>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program = ObjcInbox::program(scope, &this)?;
        let (protocols, functions) = (protocols.get(scope)?.with(scope, |p| p.protocols.clone())?, ObjcFunctions::take(scope, &functions)?);
        callback::implement(program, &protocols, functions).map(|(id, o)| ObjcHandler { id, object: Some(o), class: None }).map_err(failure)
    }
    /// A class that extends another one. Without a name ("") it gets one.
    #[lith(receiver)]
    pub fn extend(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, parent: Pinned<ObjcClass>, name: String, protocols: Pinned<ObjcProtocols>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program = ObjcInbox::program(scope, &this)?;
        let parent = parent.get(scope)?.with(scope, |c| c.class.clone())?;
        let (protocols, functions) = (protocols.get(scope)?.with(scope, |p| p.protocols.clone())?, ObjcFunctions::take(scope, &functions)?);
        let made = callback::extend(program, &parent, (!name.is_empty()).then_some(name.as_str()), &protocols, functions);
        made.map(|(id, class)| ObjcHandler { id, object: None, class: Some(class) }).map_err(failure)
    }
}

/// Functions of the program, and the block, the object or the class that calls them.
#[lith::class]
#[repr(C)]
pub struct ObjcHandler {
    id: u64,
    object: Option<lith_core::objc::runtime::Reference>,
    class: Option<lith_core::objc::runtime::Class>,
}
#[lith::methods]
impl ObjcHandler {
    pub fn id(&self) -> f64 {
        self.id as f64
    }
    /// Takes the block or the object: from here on TypeScript holds it alone.
    pub fn object(&mut self) -> Option<ObjcObject> {
        self.object.take().map(ObjcObject::new)
    }
    pub fn class(&self) -> Option<ObjcClass> {
        self.class.clone().map(|class| ObjcClass { class })
    }
    /// The functions are not called any more.
    pub fn close(&self) {
        callback::forget(self.id);
    }
}

/// A call that waits for an answer. Without one, the caller hears that there will be none when this is collected.
#[lith::class]
#[repr(C)]
pub struct ObjcCall {
    call: Call,
}
#[lith::methods]
impl ObjcCall {
    /// The `id` of its [`ObjcHandler`].
    pub fn id(&self) -> f64 {
        self.call.id as f64
    }
    /// The index of the method; -1: no call, but nobody can call these functions any more.
    pub fn method(&self) -> i32 {
        self.call.method
    }
    pub fn values(&mut self) -> ObjcValues {
        ObjcValues::of(std::mem::take(&mut self.call.values))
    }
    /// The result, if the method has one, and then the values behind its pointers.
    #[lith(receiver)]
    pub fn answer(this: Pinned<ObjcCall>, scope: &mut Scope<'_>, result: Pinned<ObjcValues>) -> lith::Result<()> {
        let values = result.get(scope)?.with_mut(scope, ObjcValues::take_all)?;
        this.get(scope)?.with_mut(scope, |c| c.call.finish(Ok(values)))
    }
    /// The function threw. `error` has the `NSError` for the caller, or nothing.
    #[lith(receiver)]
    pub fn throw(this: Pinned<ObjcCall>, scope: &mut Scope<'_>, error: Pinned<ObjcValues>) -> lith::Result<()> {
        let error = error.get(scope)?.with_mut(scope, |v| v.one().ok())?;
        this.get(scope)?.with_mut(scope, |c| c.call.finish(Err(error)))
    }
}
