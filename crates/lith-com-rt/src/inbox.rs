//! Calls from Windows to functions of the program.
use crate::failure;
use crate::types::{signature, ComInterface, ComType, ComTypes};
use crate::values::{ComObject, ComValues};
use lith::{Error, Pinned, Port, Scope};
use lith_core::called;
use lith_core::com::runtime::Reference;
use lith_core::com::{callback, Call, Function, Program};
use std::sync::Arc;

/// Where the calls to this isolate arrive, each as a ticket.
#[lith::class]
#[repr(C)]
pub struct ComInbox {
    program: Arc<Program>,
}
impl Drop for ComInbox {
    fn drop(&mut self) {
        callback::forget_all(&self.program);
        self.program.end();
    }
}

/// Methods and how to answer for their functions.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ComFunctions {
    functions: Vec<Function>,
}
#[lith::methods]
impl ComFunctions {
    #[lith(constructor)]
    pub fn new() -> ComFunctions {
        ComFunctions::default()
    }
    /// `slot` is the entry of an interface of classic COM, or -1. `patience` is in milliseconds, and -1 for a caller that does not wait.
    /// `otherwise` has the result after that time, or nothing.
    #[lith(receiver)]
    pub fn add(this: Pinned<ComFunctions>, scope: &mut Scope<'_>, name: String, slot: i32, parameters: Pinned<ComTypes>, result: Pinned<ComType>, direct: bool, patience: f64, otherwise: Pinned<ComValues>) -> lith::Result<()> {
        let signature = signature(scope, &parameters, &result)?;
        let otherwise = otherwise.get(scope)?.with_mut(scope, |v| v.one().ok())?;
        this.get(scope)?.with_mut(scope, |f| f.functions.push(Function { name, slot: usize::try_from(slot).ok(), signature, direct, patience: called::patience(patience), otherwise }))
    }
}
impl ComFunctions {
    fn take(scope: &mut Scope<'_>, functions: &Pinned<ComFunctions>) -> lith::Result<Vec<Function>> {
        functions.get(scope)?.with_mut(scope, |f| std::mem::take(&mut f.functions))
    }
}

impl ComInbox {
    fn program(scope: &mut Scope<'_>, this: &Pinned<ComInbox>) -> lith::Result<Arc<Program>> {
        this.get(scope)?.with(scope, |i| i.program.clone())
    }
}
#[lith::methods]
impl ComInbox {
    pub fn open(scope: &mut Scope<'_>, receive: Port<u32>) -> lith::Result<ComInbox> {
        Ok(ComInbox { program: Program::open(scope, receive)? })
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Pinned<ComInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        ComInbox::program(scope, &this)?.keep_running(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<ComCall> {
        self.program.take(ticket).map(|call| ComCall { call })
    }
    /// A delegate for the one function.
    #[lith(receiver)]
    pub fn delegate(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComType>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program = ComInbox::program(scope, &this)?;
        let of = ComType::get(scope, &of)?;
        let function = ComFunctions::take(scope, &functions)?.pop().ok_or_else(|| Error::Message("lith: com: a delegate needs a function".into()))?;
        callback::delegate(program, &of, function).map(ComHandler::new).map_err(failure)
    }
    /// An object with an interface of the Windows Runtime.
    #[lith(receiver)]
    pub fn implement(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComType>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program = ComInbox::program(scope, &this)?;
        let (of, functions) = (ComType::get(scope, &of)?, ComFunctions::take(scope, &functions)?);
        callback::implement(program, &of, functions).map(ComHandler::new).map_err(failure)
    }
    /// An object with an interface of classic COM.
    #[lith(receiver)]
    pub fn implement_entries(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComInterface>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program = ComInbox::program(scope, &this)?;
        let (of, functions) = (ComInterface::of_program(scope, &of)?, ComFunctions::take(scope, &functions)?);
        callback::implement_entries(program, &of, functions).map(ComHandler::new).map_err(failure)
    }
}

/// Functions of the program, and the object that calls them.
#[lith::class]
#[repr(C)]
pub struct ComHandler {
    id: u64,
    object: Option<Reference>,
}
impl ComHandler {
    fn new((id, object): (u64, Reference)) -> ComHandler {
        ComHandler { id, object: Some(object) }
    }
}
#[lith::methods]
impl ComHandler {
    pub fn id(&self) -> f64 {
        self.id as f64
    }
    /// Takes the object: from here on TypeScript holds it alone.
    pub fn object(&mut self) -> Option<ComObject> {
        self.object.take().map(ComObject::new)
    }
    /// The functions are not called any more.
    pub fn close(&self) {
        callback::forget(self.id);
    }
}

/// A call that waits for an answer. Without one, the caller hears that there will be none when this is collected.
#[lith::class]
#[repr(C)]
pub struct ComCall {
    call: Call,
}
#[lith::methods]
impl ComCall {
    /// The `id` of its [`ComHandler`].
    pub fn id(&self) -> f64 {
        self.call.id as f64
    }
    /// The index of the method; -1: no call, but nobody can call these functions any more.
    pub fn method(&self) -> i32 {
        self.call.method
    }
    pub fn values(&mut self) -> ComValues {
        ComValues::of(std::mem::take(&mut self.call.values))
    }
    /// The result, if the method has one, and then the values behind its pointers.
    #[lith(receiver)]
    pub fn answer(this: Pinned<ComCall>, scope: &mut Scope<'_>, result: Pinned<ComValues>) -> lith::Result<()> {
        let values = result.get(scope)?.with_mut(scope, ComValues::take_all)?;
        this.get(scope)?.with_mut(scope, |c| c.call.finish(Ok(values)))
    }
    /// The function threw, or the program has no function any more. The caller gets this HRESULT and text.
    #[lith(receiver)]
    pub fn throw(this: Pinned<ComCall>, scope: &mut Scope<'_>, code: i32, text: String) -> lith::Result<()> {
        this.get(scope)?.with_mut(scope, |c| c.call.finish(Err((code, text))))
    }
}
