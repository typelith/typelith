//! Frameworks, classes, and the calls of their methods and of blocks.
use crate::failure;
use crate::types::{signature, ObjcType, ObjcTypes};
use crate::values::{ObjcObject, ObjcValues};
use lith::__native::StaticCompletion;
use lith::{Any, Error, Pinned, Promise, Scope};
use lith_core::kernel::lend;
use lith_core::objc::runtime::{self, Callable, Class, Exported, Kind, Member, Protocol};
use lith_core::objc::Value;
use std::sync::Arc;

#[lith::class]
#[repr(C)]
pub struct ObjcRuntime {}
#[lith::methods]
impl ObjcRuntime {
    pub fn load(name: String) -> Result<(), Error> {
        runtime::load(&name).map_err(failure)
    }
    pub fn constant(scope: &mut Scope<'_>, name: String, of: Pinned<ObjcType>) -> lith::Result<ObjcValues> {
        let of = ObjcType::of(scope, &of)?;
        runtime::constant(&name, &of).map(|v| ObjcValues::of([v])).map_err(failure)
    }
}

#[lith::class]
#[repr(C)]
pub struct ObjcClass {
    pub(crate) class: Class,
}
#[lith::methods]
impl ObjcClass {
    pub fn find(name: String) -> Result<ObjcClass, Error> {
        Class::find(&name).map(|class| ObjcClass { class }).map_err(failure)
    }
    pub fn exists(name: String) -> bool {
        Class::find(&name).is_ok()
    }
    /// The class as an object.
    pub fn object(&self) -> ObjcObject {
        ObjcObject::new(self.class.object())
    }
    /// The getter or the setter that a property names, or "" when it has the usual one.
    pub fn accessor(&self, property: String, fixed: bool, set: bool) -> String {
        let (getter, setter) = self.class.property(&property, fixed);
        if set { setter } else { getter }.unwrap_or_default()
    }
    /// `kind` is a number of `lith_core::objc::runtime::Kind`.
    #[lith(receiver)]
    pub fn member(this: Pinned<ObjcClass>, scope: &mut Scope<'_>, selector: String, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>, kind: u32) -> lith::Result<ObjcMember> {
        let kind = Kind::of(kind).ok_or_else(|| Error::Message(format!("lith: objc: there is no kind {kind}")))?;
        let class = this.get(scope)?.with(scope, |c| c.class.clone())?;
        let (owner, signature) = (class.name.clone(), signature(scope, &parameters, &result)?);
        ObjcMember::new(Member::new(Some(class), &owner, &selector, signature, kind))
    }
}

#[lith::class]
#[repr(C)]
pub struct ObjcProtocol {
    protocol: Protocol,
}
#[lith::methods]
impl ObjcProtocol {
    /// Nothing when no loaded library uses the protocol.
    pub fn find(name: String) -> Result<Option<ObjcProtocol>, Error> {
        Protocol::find(&name).map(|p| p.map(|protocol| ObjcProtocol { protocol })).map_err(failure)
    }
}
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ObjcProtocols {
    pub(crate) protocols: Vec<Protocol>,
}
#[lith::methods]
impl ObjcProtocols {
    #[lith(constructor)]
    pub fn new() -> ObjcProtocols {
        ObjcProtocols::default()
    }
    #[lith(receiver)]
    pub fn add(this: Pinned<ObjcProtocols>, scope: &mut Scope<'_>, protocol: Pinned<ObjcProtocol>) -> lith::Result<()> {
        let protocol = protocol.get(scope)?.with(scope, |p| p.protocol.clone())?;
        this.get(scope)?.with_mut(scope, |p| p.protocols.push(protocol))
    }
}

/// Calls something on this thread. `values` has the arguments; then it has the result. While Objective-C calls back on this thread,
/// `receive` is called with the ticket of each call (`ObjcInbox`).
fn call(scope: &mut Scope<'_>, values: &Pinned<ObjcValues>, receive: &Pinned<Any>, call: impl FnOnce(&[Value]) -> lith_core::objc::Result<Vec<Value>>) -> lith::Result<()> {
    let arguments = values.get(scope)?.with_mut(scope, ObjcValues::take_all)?;
    let receive = receive.get(scope)?;
    // the arguments go inside too: what they release can call the program
    let result = ObjcValues::outcome(lend(scope, &receive, || {
        let arguments = arguments;
        call(&arguments)
    }))?;
    values.get(scope)?.with_mut(scope, |v| *v = result)
}
/// The same on another thread, which may block: one of the pool, or the main thread.
fn call_elsewhere(scope: &mut Scope<'_>, values: &Pinned<ObjcValues>, main: bool, completion: StaticCompletion, call: impl FnOnce(&[Value]) -> lith_core::objc::Result<Vec<Value>> + Send + 'static) -> lith::Result<Promise<ObjcValues>> {
    let arguments = values.get(scope)?.with_mut(scope, ObjcValues::take_all)?;
    completion.scalar(scope, async move {
        let run = move || call(&arguments);
        let result = if main {
            let (done, result) = tokio::sync::oneshot::channel();
            runtime::on_main(move || drop(done.send(run()))).map_err(failure)?;
            result.await.map_err(|_| Error::Message("The main thread did not run the call".into()))?
        } else {
            lith_core::exec::shared_runtime().spawn_blocking(run).await.map_err(|e| Error::Message(format!("lith: objc: {e}")))?
        };
        ObjcValues::outcome(result)
    })
}

/// A method or a C function with the signature that the program declared.
#[lith::class]
#[repr(C)]
pub struct ObjcMember {
    call: Arc<dyn Fn(&[Value]) -> lith_core::objc::Result<Vec<Value>> + Send + Sync>,
}
impl ObjcMember {
    fn new(made: lith_core::objc::Result<Member>) -> lith::Result<ObjcMember> {
        made.map(|m| ObjcMember { call: Arc::new(move |values| m.call(values)) }).map_err(failure)
    }
}
#[lith::methods]
impl ObjcMember {
    /// A method of any object that has it. `owner` is the protocol that it is from.
    pub fn of_protocol(scope: &mut Scope<'_>, owner: String, selector: String, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>) -> lith::Result<ObjcMember> {
        let signature = signature(scope, &parameters, &result)?;
        ObjcMember::new(Member::new(None, &owner, &selector, signature, Kind::Method))
    }
    /// A C function. `owned`: its result belongs to the caller.
    pub fn function(scope: &mut Scope<'_>, name: String, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>, owned: bool) -> lith::Result<ObjcMember> {
        let signature = signature(scope, &parameters, &result)?;
        Exported::find(&name, signature, owned).map(|f| ObjcMember { call: Arc::new(move |values| f.call(values)) }).map_err(failure)
    }
    /// `values` has the object first, when the method belongs to one.
    #[lith(receiver)]
    pub fn call(this: Pinned<ObjcMember>, scope: &mut Scope<'_>, values: Pinned<ObjcValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let member = this.get(scope)?.with(scope, |m| m.call.clone())?;
        call(scope, &values, &receive, |v| member(v))
    }
    #[lith(receiver)]
    pub fn call_elsewhere(this: Pinned<ObjcMember>, scope: &mut Scope<'_>, values: Pinned<ObjcValues>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ObjcValues>> {
        let member = this.get(scope)?.with(scope, |m| m.call.clone())?;
        call_elsewhere(scope, &values, main, completion, move |v| member(v))
    }
}

/// The signature of blocks that the program calls.
#[lith::class]
#[repr(C)]
pub struct ObjcCallable {
    callable: Arc<Callable>,
}
#[lith::methods]
impl ObjcCallable {
    pub fn of(scope: &mut Scope<'_>, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>) -> lith::Result<ObjcCallable> {
        let signature = signature(scope, &parameters, &result)?;
        Callable::new(signature).map(|c| ObjcCallable { callable: Arc::new(c) }).map_err(failure)
    }
    #[lith(receiver)]
    pub fn call(this: Pinned<ObjcCallable>, scope: &mut Scope<'_>, block: Pinned<ObjcObject>, values: Pinned<ObjcValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let callable = this.get(scope)?.with(scope, |c| c.callable.clone())?;
        let block = block.get(scope)?.with(scope, ObjcObject::open)??;
        call(scope, &values, &receive, |v| callable.call(&block, v))
    }
    #[lith(receiver)]
    pub fn call_elsewhere(this: Pinned<ObjcCallable>, scope: &mut Scope<'_>, block: Pinned<ObjcObject>, values: Pinned<ObjcValues>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ObjcValues>> {
        let callable = this.get(scope)?.with(scope, |c| c.callable.clone())?;
        let block = block.get(scope)?.with(scope, ObjcObject::open)??;
        call_elsewhere(scope, &values, main, completion, move |v| callable.call(&block, v))
    }
}
