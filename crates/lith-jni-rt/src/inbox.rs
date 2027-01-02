//! Calls from Java to functions of the program.
use crate::calls::{or_thrown, JniClass};
use crate::values::{JniObject, JniValues};
use lith::{Managed, Port, Scope};
use lith_core::called;
use lith_core::jni::callback::{self, Call, Function, Program};
use lith_core::jni::value::Value;
use lith_core::jni::vm::Reference;
use std::sync::Arc;

/// Where the calls from Java to this isolate arrive, each as a ticket.
#[lith::class]
#[repr(C)]
pub struct JniInbox {
    program: Arc<Program>,
}
impl Drop for JniInbox {
    fn drop(&mut self) {
        callback::forget_all(&self.program);
        self.program.end();
    }
}

/// Methods and how to answer for their functions, for [`JniInbox::handler`].
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct JniFunctions {
    functions: Vec<Function>,
}
#[lith::methods]
impl JniFunctions {
    #[lith(constructor)]
    pub fn new() -> JniFunctions {
        JniFunctions::default()
    }
    /// `patience` is in milliseconds, and -1 for a caller that does not wait. `otherwise` has the answer after that time, or nothing.
    #[lith(receiver)]
    pub fn add(this: Managed<'_, JniFunctions>, scope: &mut Scope<'_>, name: String, descriptor: String, patience: f64, otherwise: Managed<'_, JniValues>) -> lith::Result<()> {
        let otherwise = otherwise.with_mut(scope, |v| v.one().ok())?;
        this.with_mut(scope, |f| f.functions.push(Function { name, descriptor, patience: called::patience(patience), otherwise }))
    }
}

#[lith::methods]
impl JniInbox {
    /// `class_file` has the bytes of `lith.ffi.Callback`, for a VM that does not have that class yet.
    pub fn open(scope: &mut Scope<'_>, class_file: Vec<u8>, receive: Port<u32>, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniInbox>> {
        let program = Program::open(scope, receive.clone())?;
        let made = callback::install(|| class_file).map(|()| JniInbox { program });
        let made = or_thrown(scope, &failed, made)?;
        if made.is_none() {
            receive.close(scope)?;
        }
        Ok(made)
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Managed<'_, JniInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        let program = this.with(scope, |i| i.program.clone())?;
        program.keep_running(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<JniCall> {
        self.program.take(ticket).map(|call| JniCall { call })
    }
    /// The functions for methods of an interface, or with `extend` of a class.
    #[lith(receiver)]
    pub fn handler(this: Managed<'_, JniInbox>, scope: &mut Scope<'_>, of: Managed<'_, JniClass>, functions: Managed<'_, JniFunctions>, extend: bool, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniCallback>> {
        let program = this.with(scope, |i| i.program.clone())?;
        let class = of.with(scope, |c| c.class.clone())?;
        let functions = functions.with_mut(scope, |f| std::mem::take(&mut f.functions))?;
        let made = callback::handler(program, &class, functions, extend).map(|(id, object)| JniCallback { id, object });
        or_thrown(scope, &failed, made)
    }
}

/// The functions of an object, and the `lith.ffi.Callback` that leads to them.
#[lith::class]
#[repr(C)]
pub struct JniCallback {
    id: u64,
    object: Reference,
}
#[lith::methods]
impl JniCallback {
    pub fn id(&self) -> f64 {
        self.id as f64
    }
    pub fn object(&self) -> JniObject {
        JniObject::new(self.object.clone())
    }
    /// An object that implements the interface with the functions.
    #[lith(receiver)]
    pub fn implement(this: Managed<'_, JniCallback>, scope: &mut Scope<'_>, of: Managed<'_, JniClass>, failed: Managed<'_, JniValues>) -> lith::Result<Option<JniObject>> {
        let handler = this.with(scope, |c| c.object.clone())?;
        let class = of.with(scope, |c| c.class.clone())?;
        or_thrown(scope, &failed, callback::implement(&class, &handler).map(JniObject::new))
    }
    /// Java gets an exception for every further call.
    pub fn close(&self) {
        callback::forget(self.id);
    }
}

/// A call that waits for an answer. Without one, the caller hears that there will be none when this is collected.
#[lith::class]
#[repr(C)]
pub struct JniCall {
    call: Call,
}
#[lith::methods]
impl JniCall {
    /// The `id` of its [`JniCallback`].
    pub fn object(&self) -> f64 {
        self.call.id as f64
    }
    /// The index of the method; -1: no call, but Java has collected the object.
    pub fn method(&self) -> i32 {
        self.call.method
    }
    pub fn values(&mut self) -> JniValues {
        JniValues::of(std::mem::take(&mut self.call.values))
    }
    /// The one value of `result`, or nothing for a method without a result.
    #[lith(receiver)]
    pub fn answer(this: Managed<'_, JniCall>, scope: &mut Scope<'_>, result: Managed<'_, JniValues>) -> lith::Result<()> {
        let value = result.with_mut(scope, JniValues::one)?.unwrap_or(Value::Null);
        this.with_mut(scope, |c| c.call.finish(Ok(value)))
    }
    /// The caller gets an exception.
    #[lith(receiver)]
    pub fn throw(this: Managed<'_, JniCall>, scope: &mut Scope<'_>, exception: Managed<'_, JniObject>) -> lith::Result<()> {
        let exception = exception.with(scope, JniObject::open)??;
        this.with_mut(scope, |c| c.call.finish(Err(exception)))
    }
}
