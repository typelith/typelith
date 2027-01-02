//! The VM, classes, and the calls of their members. What Java can refuse takes `failed`, which gets the exception when the result is undefined.
use crate::failure;
use crate::values::{JniObject, JniValues};
use lith::__native::StaticCompletion;
use lith::{Any, Error, Pinned, Promise, Scope};
use lith_core::jni::member::{Class, Kind, Member};
use lith_core::jni::{callback, vm};
use lith_core::kernel::lend;
use std::sync::Arc;

#[lith::class]
#[repr(C)]
pub struct JniVm {}
#[lith::methods]
impl JniVm {
    /// `home` empty: `JAVA_HOME`, else the `java` on the path.
    pub fn start(home: String, class_path: Vec<String>, options: Vec<String>) -> Result<(), Error> {
        vm::start((!home.is_empty()).then_some(home.as_str()), &class_path, &options).map_err(Error::Message)
    }
    pub fn running() -> bool {
        vm::running()
    }
}

pub(crate) fn or_thrown<T>(scope: &mut Scope<'_>, failed: &Pinned<JniValues>, result: vm::Result<T>) -> lith::Result<Option<T>> {
    let fail = match result {
        Ok(v) => return Ok(Some(v)),
        Err(e) => JniValues::outcome(Err(e))?,
    };
    failed.get(scope)?.with_mut(scope, |v| *v = fail)?;
    Ok(None)
}

#[lith::class]
#[repr(C)]
pub struct JniClass {
    pub(crate) class: Class,
}
#[lith::methods]
impl JniClass {
    /// The class with a name as `Class.getName` has it.
    pub fn find(scope: &mut Scope<'_>, name: String, failed: Pinned<JniValues>) -> lith::Result<Option<JniClass>> {
        or_thrown(scope, &failed, Class::find(&name).map(|class| JniClass { class }))
    }
    /// A class from the bytes of a class file.
    pub fn define(scope: &mut Scope<'_>, name: String, bytes: Vec<u8>, failed: Pinned<JniValues>) -> lith::Result<Option<JniClass>> {
        or_thrown(scope, &failed, Class::define(&name, &bytes).map(|class| JniClass { class }))
    }
    /// `kind` is a number of `lith_core::jni::member::Kind`.
    #[lith(receiver)]
    pub fn member(this: Pinned<JniClass>, scope: &mut Scope<'_>, name: String, descriptor: String, kind: u32, failed: Pinned<JniValues>) -> lith::Result<Option<JniMember>> {
        let kind = Kind::of(kind).ok_or_else(|| Error::Message(format!("lith: jni: there is no kind {kind}")))?;
        let class = this.get(scope)?.with(scope, |c| c.class.clone())?;
        or_thrown(scope, &failed, Member::find(&class, &name, &descriptor, kind).map(|m| JniMember { member: Arc::new(m) }))
    }
    /// The `java.lang.Class`.
    pub fn object(&self) -> JniObject {
        JniObject::new(self.class.object())
    }
}

/// A method, a constructor or a field that was found.
#[lith::class]
#[repr(C)]
pub struct JniMember {
    member: Arc<Member>,
}
#[lith::methods]
impl JniMember {
    /// Calls it on this thread. `values` has the object, when the member belongs to one, and the arguments; then it has the result.
    /// While Java calls back on this thread, `receive` is called with the ticket of each call (`JniInbox`).
    #[lith(receiver)]
    pub fn call(this: Pinned<JniMember>, scope: &mut Scope<'_>, values: Pinned<JniValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let member = this.get(scope)?.with(scope, |m| m.member.clone())?;
        let arguments = values.get(scope)?.with_mut(scope, JniValues::take_all)?;
        let receive = receive.get(scope)?;
        let result = JniValues::outcome(lend(scope, &receive, || member.call(&arguments)))?;
        values.get(scope)?.with_mut(scope, |v| *v = result)
    }
    /// The same on another thread, which may block: one of the pool, or the main thread of Android.
    #[lith(receiver)]
    pub fn call_elsewhere(this: Pinned<JniMember>, scope: &mut Scope<'_>, values: Pinned<JniValues>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<JniValues>> {
        let member = this.get(scope)?.with(scope, |m| m.member.clone())?;
        let arguments = values.get(scope)?.with_mut(scope, JniValues::take_all)?;
        completion.scalar(scope, async move {
            let result = if main {
                let (done, result) = tokio::sync::oneshot::channel();
                callback::on_main(move || drop(done.send(member.call(&arguments)))).map_err(failure)?;
                result.await.map_err(|_| Error::Message("The main thread did not run the call".into()))?
            } else {
                lith_core::exec::shared_runtime().spawn_blocking(move || member.call(&arguments)).await.map_err(|e| Error::Message(format!("lith: jni: {e}")))?
            };
            JniValues::outcome(result)
        })
    }
}
