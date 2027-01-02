//! Calls from Java to functions of the program.
use crate::calls::{or_thrown, JniClass};
use crate::values::{JniObject, JniValues};
use lith::{Pinned, Port, Scope};
use lith_core::jni::callback::{self, Answer, Asked, Function, Program};
use lith_core::jni::value::Value;
use lith_core::jni::vm::Reference;
use lith_core::kernel::{reenter, Immediate};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// What the program has to take.
enum Event {
    Call(Asked),
    /// Java collected this object
    Collected(u64),
}
#[derive(Default)]
struct Waiting {
    last: u32,
    events: HashMap<u32, Event>,
}
struct Queue {
    waiting: Mutex<Waiting>,
    port: Mutex<Port<u32>>,
}
impl Queue {
    fn put(&self, event: Event) -> u32 {
        let mut w = self.waiting.lock();
        while { w.last = w.last.wrapping_add(1); w.events.contains_key(&w.last) } {}
        let ticket = w.last;
        w.events.insert(ticket, event);
        ticket
    }
    fn send(&self, event: Event) {
        // the lock is held until the ticket is posted, so events arrive in their order
        let port = self.port.lock();
        port.post(self.put(event));
    }
}
impl Program for Queue {
    fn run(&self, asked: Asked) -> bool {
        let ticket = self.put(Event::Call(asked));
        let ran = reenter(&[Immediate::Number(ticket.into())]).is_some();
        // taken, unless nothing ran or the program is out of stack; then the caller hears that there is no answer
        self.waiting.lock().events.remove(&ticket);
        ran
    }
    fn post(&self, asked: Asked) {
        self.send(Event::Call(asked));
    }
    fn collected(&self, object: u64) {
        self.send(Event::Collected(object));
    }
}

/// Where the calls from Java to this isolate arrive, each as a ticket.
#[lith::class]
#[repr(C)]
pub struct JniInbox {
    queue: Arc<Queue>,
}
impl Drop for JniInbox {
    fn drop(&mut self) {
        let program: Arc<dyn Program> = self.queue.clone();
        callback::forget_all(&program);
        // the callers that wait hear that there is no answer
        let events = std::mem::take(&mut self.queue.waiting.lock().events);
        drop(events);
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
    pub fn add(this: Pinned<JniFunctions>, scope: &mut Scope<'_>, name: String, descriptor: String, patience: f64, otherwise: Pinned<JniValues>) -> lith::Result<()> {
        let otherwise = otherwise.get(scope)?.with_mut(scope, |v| v.one().ok())?;
        let patience = (patience >= 0.).then(|| Duration::from_millis(patience as u64));
        this.get(scope)?.with_mut(scope, |f| f.functions.push(Function { name, descriptor, patience, otherwise }))
    }
}

#[lith::methods]
impl JniInbox {
    /// `class_file` has the bytes of `lith.ffi.Callback`, for a VM that does not have that class yet.
    pub fn open(scope: &mut Scope<'_>, class_file: Vec<u8>, receive: Port<u32>, failed: Pinned<JniValues>) -> lith::Result<Option<JniInbox>> {
        // it keeps the program running only while the program says so
        receive.set_referenced(scope, false)?;
        let made = callback::install(|| class_file).map(|()| JniInbox { queue: Arc::new(Queue { waiting: Mutex::default(), port: Mutex::new(receive.clone()) }) });
        let made = or_thrown(scope, &failed, made)?;
        if made.is_none() {
            receive.close(scope)?;
        }
        Ok(made)
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Pinned<JniInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        let port = this.get(scope)?.with(scope, |i| i.queue.port.lock().clone())?;
        port.set_referenced(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<JniCall> {
        Some(match self.queue.waiting.lock().events.remove(&ticket)? {
            Event::Call(a) => JniCall { object: a.object, method: a.method as i32, values: a.values, answer: Some(a.answer) },
            Event::Collected(object) => JniCall { object, method: -1, values: Vec::new(), answer: None },
        })
    }
    /// The functions for methods of an interface, or with `extend` of a class.
    #[lith(receiver)]
    pub fn handler(this: Pinned<JniInbox>, scope: &mut Scope<'_>, of: Pinned<JniClass>, functions: Pinned<JniFunctions>, extend: bool, failed: Pinned<JniValues>) -> lith::Result<Option<JniCallback>> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
        let class = of.get(scope)?.with(scope, |c| c.class.clone())?;
        let functions = functions.get(scope)?.with_mut(scope, |f| std::mem::take(&mut f.functions))?;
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
    pub fn implement(this: Pinned<JniCallback>, scope: &mut Scope<'_>, of: Pinned<JniClass>, failed: Pinned<JniValues>) -> lith::Result<Option<JniObject>> {
        let handler = this.get(scope)?.with(scope, |c| c.object.clone())?;
        let class = of.get(scope)?.with(scope, |c| c.class.clone())?;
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
    object: u64,
    method: i32,
    values: Vec<Value>,
    answer: Option<mpsc::Sender<Answer>>,
}
impl JniCall {
    fn finish(&mut self, answer: Answer) {
        if let Some(caller) = self.answer.take() {
            // one that stopped waiting has its answer already
            let _ = caller.send(answer);
        }
    }
}
#[lith::methods]
impl JniCall {
    /// The `id` of its [`JniCallback`].
    pub fn object(&self) -> f64 {
        self.object as f64
    }
    /// The index of the method; -1: no call, but Java has collected the object.
    pub fn method(&self) -> i32 {
        self.method
    }
    pub fn values(&mut self) -> JniValues {
        JniValues::of(std::mem::take(&mut self.values))
    }
    /// The one value of `result`, or nothing for a method without a result.
    #[lith(receiver)]
    pub fn answer(this: Pinned<JniCall>, scope: &mut Scope<'_>, result: Pinned<JniValues>) -> lith::Result<()> {
        let value = result.get(scope)?.with_mut(scope, JniValues::one)?.unwrap_or(Value::Null);
        this.get(scope)?.with_mut(scope, |c| c.finish(Ok(value)))
    }
    /// The caller gets an exception.
    #[lith(receiver)]
    pub fn throw(this: Pinned<JniCall>, scope: &mut Scope<'_>, exception: Pinned<JniObject>) -> lith::Result<()> {
        let exception = exception.get(scope)?.with(scope, JniObject::open)??;
        this.get(scope)?.with_mut(scope, |c| c.finish(Err(exception)))
    }
}
