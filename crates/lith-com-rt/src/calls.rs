//! The calls of methods.
use crate::failure;
use crate::types::{signature, ComInterface, ComType, ComTypes};
use crate::values::ComValues;
use lith::__native::StaticCompletion;
use lith::{Any, Error, Pinned, Promise, Scope};
use lith_core::com::runtime::{self, Member};
use lith_core::com::{Entry, Kind, Value};
use lith_core::kernel::lend;
use std::sync::Arc;

type Outcome = lith_core::com::Result<Vec<Value>>;

/// Runs `run` where it may block: on a thread of the pool, or on the one with the message loop.
pub(crate) fn elsewhere<T: Send + 'static>(scope: &mut Scope<'_>, main: bool, completion: StaticCompletion, run: impl FnOnce() -> T + Send + 'static, done: impl FnOnce(T) -> Result<ComValues, Error> + Send + 'static) -> lith::Result<Promise<ComValues>> {
    completion.scalar(scope, async move {
        done(if main {
            let (say, said) = tokio::sync::oneshot::channel();
            runtime::on_main(move || drop(say.send(run()))).map_err(failure)?;
            said.await.map_err(|_| Error::Message("The thread with the message loop did not run the call".into()))?
        } else {
            lith_core::exec::shared_runtime().spawn_blocking(run).await.map_err(|e| Error::Message(format!("lith: com: {e}")))?
        })
    })
}

/// Runs `run` on this thread and puts what it gives into `values`. While Windows calls back on this thread, `receive` is called with the ticket
/// of each call (`ComInbox`).
pub(crate) fn inside(scope: &mut Scope<'_>, values: &Pinned<ComValues>, receive: &Pinned<Any>, run: impl FnOnce() -> Outcome) -> lith::Result<()> {
    let receive = receive.get(scope)?;
    let result = ComValues::outcome(lend(scope, &receive, run))?;
    values.get(scope)?.with_mut(scope, |v| *v = result)
}

/// A method with the signature that the program declared.
#[lith::class]
#[repr(C)]
pub struct ComMember {
    member: Arc<Member>,
}
#[lith::methods]
impl ComMember {
    /// A method of the Windows Runtime by the name in its metadata. `kind` is a number of `lith_core::com::Kind`.
    pub fn named(scope: &mut Scope<'_>, owner: Pinned<ComType>, name: String, parameters: Pinned<ComTypes>, result: Pinned<ComType>, kind: u32) -> lith::Result<ComMember> {
        let kind = Kind::of(kind).ok_or_else(|| Error::Message(format!("lith: com: there is no kind {kind}")))?;
        let (owner, signature) = (ComType::get(scope, &owner)?, signature(scope, &parameters, &result)?);
        Member::named(&owner, &name, &signature, kind).map(|m| ComMember { member: Arc::new(m) }).map_err(failure)
    }
    /// An entry of an interface of classic COM.
    pub fn entry(scope: &mut Scope<'_>, of: Pinned<ComInterface>, slot: u32, parameters: Pinned<ComTypes>, result: Pinned<ComType>, direct: bool) -> lith::Result<ComMember> {
        let interface = ComInterface::of_program(scope, &of)?;
        let entry = Entry { interface, slot: slot as usize, signature: signature(scope, &parameters, &result)?, direct };
        Member::entry(&entry).map(|m| ComMember { member: Arc::new(m) }).map_err(failure)
    }
    /// Calls it on this thread. `values` has the arguments, and first the object when the method belongs to one; then it has the result.
    #[lith(receiver)]
    pub fn call(this: Pinned<ComMember>, scope: &mut Scope<'_>, values: Pinned<ComValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let member = this.get(scope)?.with(scope, |m| m.member.clone())?;
        let arguments = values.get(scope)?.with_mut(scope, ComValues::take_all)?;
        // the arguments go inside too: what they release can call the program
        inside(scope, &values, &receive, move || member.call(&arguments))
    }
    #[lith(receiver)]
    pub fn call_elsewhere(this: Pinned<ComMember>, scope: &mut Scope<'_>, values: Pinned<ComValues>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let member = this.get(scope)?.with(scope, |m| m.member.clone())?;
        let arguments = values.get(scope)?.with_mut(scope, ComValues::take_all)?;
        elsewhere(scope, main, completion, move || member.call(&arguments), ComValues::outcome)
    }
}
