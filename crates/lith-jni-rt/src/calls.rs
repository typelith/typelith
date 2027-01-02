//! The VM, classes, and the calls of their members. What Java can refuse takes `failed`, which gets the exception when the result is undefined.
use crate::values::{JniObject, JniValues};
use lith::{Error, Managed, Scope};
use lith_core::jni::member::{Class, Kind, Member};
use lith_core::jni::vm;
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

pub(crate) fn or_thrown<T>(scope: &mut Scope<'_>, failed: &Managed<'_, JniValues>, result: vm::Result<T>) -> lith::Result<Option<T>> {
    let fail = match result {
        Ok(v) => return Ok(Some(v)),
        Err(e) => JniValues::outcome(Err(e))?,
    };
    failed.with_mut(scope, |v| *v = fail)?;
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
    pub fn find(scope: &mut Scope<'_>, name: String, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniClass>> {
        or_thrown(scope, &failed, Class::find(&name).map(|class| JniClass { class }))
    }
    /// A class from the bytes of a class file.
    pub fn define(scope: &mut Scope<'_>, name: String, bytes: Vec<u8>, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniClass>> {
        or_thrown(scope, &failed, Class::define(&name, &bytes).map(|class| JniClass { class }))
    }
    /// The values for calls of a method, a constructor or a field. `kind` is a number of `lith_core::jni::member::Kind`.
    #[lith(receiver)]
    pub fn member(this: Managed<'_, JniClass>, scope: &mut Scope<'_>, name: String, descriptor: String, kind: u32, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniValues>> {
        let kind = Kind::of(kind).ok_or_else(|| Error::Message(format!("lith: jni: there is no kind {kind}")))?;
        let class = this.with(scope, |c| c.class.clone())?;
        or_thrown(scope, &failed, Member::find(&class, &name, &descriptor, kind).map(|m| JniValues::for_member(Arc::new(m))))
    }
    /// The `java.lang.Class`.
    pub fn object(&self) -> JniObject {
        JniObject::new(self.class.object())
    }
}

