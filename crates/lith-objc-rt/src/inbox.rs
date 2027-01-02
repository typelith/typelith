//! Calls from Objective-C to functions of the program.
use crate::calls::{ObjcClass, ObjcProtocols};
use crate::failure;
use crate::types::{signature, ObjcType, ObjcTypes};
use crate::values::{ObjcObject, ObjcValues};
use lith::{Error, Pinned, Port, Scope};
use lith_core::kernel::{reenter, Immediate};
use lith_core::objc::{callback, Answer, Asked, Function, Program, Value};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// What the program has to take.
enum Event {
    Call(Asked),
    /// Nobody can call these functions any more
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
    fn take(&self, ticket: u32) -> Option<Event> {
        self.waiting.lock().events.remove(&ticket)
    }
    fn send(&self, event: Event) {
        // the lock is held until the ticket is posted, so events arrive in their order
        let port = self.port.lock();
        port.post(self.put(event));
    }
}
impl Program for Queue {
    fn run(&self, asked: Asked) -> Result<(), Asked> {
        let ticket = self.put(Event::Call(asked));
        let ran = reenter(&[Immediate::Number(ticket.into())]).is_some();
        // taken, unless nothing ran or the program is out of stack; then the caller hears that there is no answer
        match self.take(ticket) {
            Some(Event::Call(asked)) if !ran => Err(asked),
            _ => Ok(()),
        }
    }
    fn post(&self, asked: Asked) {
        self.send(Event::Call(asked));
    }
    fn collected(&self, id: u64) {
        self.send(Event::Collected(id));
    }
}

/// Where the calls to this isolate arrive, each as a ticket.
#[lith::class]
#[repr(C)]
pub struct ObjcInbox {
    queue: Arc<Queue>,
}
impl Drop for ObjcInbox {
    fn drop(&mut self) {
        let program: Arc<dyn Program> = self.queue.clone();
        callback::forget_all(&program);
        // the callers that wait hear that there is no answer
        let events = std::mem::take(&mut self.queue.waiting.lock().events);
        drop(events);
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
        let patience = (patience >= 0.).then(|| Duration::from_millis(patience as u64));
        this.get(scope)?.with_mut(scope, |f| f.functions.push(Function { selector, signature, patience, otherwise }))
    }
}
impl ObjcFunctions {
    fn take(scope: &mut Scope<'_>, functions: &Pinned<ObjcFunctions>) -> lith::Result<Vec<Function>> {
        functions.get(scope)?.with_mut(scope, |f| std::mem::take(&mut f.functions))
    }
}

#[lith::methods]
impl ObjcInbox {
    pub fn open(scope: &mut Scope<'_>, receive: Port<u32>) -> lith::Result<ObjcInbox> {
        // it keeps the program running only while the program says so
        receive.set_referenced(scope, false)?;
        Ok(ObjcInbox { queue: Arc::new(Queue { waiting: Mutex::default(), port: Mutex::new(receive) }) })
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        let port = this.get(scope)?.with(scope, |i| i.queue.port.lock().clone())?;
        port.set_referenced(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<ObjcCall> {
        Some(match self.queue.take(ticket)? {
            Event::Call(a) => ObjcCall { id: a.id, method: a.method as i32, values: a.values, answer: Some(a.answer) },
            Event::Collected(id) => ObjcCall { id, method: -1, values: Vec::new(), answer: None },
        })
    }
    /// A block for the one function.
    #[lith(receiver)]
    pub fn block(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
        let function = ObjcFunctions::take(scope, &functions)?.pop().ok_or_else(|| Error::Message("lith: objc: a block needs a function".into()))?;
        callback::block(program, function).map(|(id, o)| ObjcHandler { id, object: Some(o), class: None }).map_err(failure)
    }
    /// An object that implements the protocols.
    #[lith(receiver)]
    pub fn implement(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, protocols: Pinned<ObjcProtocols>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
        let (protocols, functions) = (protocols.get(scope)?.with(scope, |p| p.protocols.clone())?, ObjcFunctions::take(scope, &functions)?);
        callback::implement(program, &protocols, functions).map(|(id, o)| ObjcHandler { id, object: Some(o), class: None }).map_err(failure)
    }
    /// A class that extends another one. Without a name ("") it gets one.
    #[lith(receiver)]
    pub fn extend(this: Pinned<ObjcInbox>, scope: &mut Scope<'_>, parent: Pinned<ObjcClass>, name: String, protocols: Pinned<ObjcProtocols>, functions: Pinned<ObjcFunctions>) -> lith::Result<ObjcHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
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
    id: u64,
    method: i32,
    values: Vec<Value>,
    answer: Option<mpsc::Sender<Answer>>,
}
impl ObjcCall {
    fn finish(this: &Pinned<ObjcCall>, scope: &mut Scope<'_>, answer: Answer) -> lith::Result<()> {
        this.get(scope)?.with_mut(scope, |c| {
            if let Some(caller) = c.answer.take() {
                // one that stopped waiting has its answer already
                let _ = caller.send(answer);
            }
        })
    }
}
#[lith::methods]
impl ObjcCall {
    /// The `id` of its [`ObjcHandler`].
    pub fn id(&self) -> f64 {
        self.id as f64
    }
    /// The index of the method; -1: no call, but nobody can call these functions any more.
    pub fn method(&self) -> i32 {
        self.method
    }
    pub fn values(&mut self) -> ObjcValues {
        ObjcValues::of(std::mem::take(&mut self.values))
    }
    /// The result, if the method has one, and then the values behind its pointers.
    #[lith(receiver)]
    pub fn answer(this: Pinned<ObjcCall>, scope: &mut Scope<'_>, result: Pinned<ObjcValues>) -> lith::Result<()> {
        let values = result.get(scope)?.with_mut(scope, ObjcValues::take_all)?;
        ObjcCall::finish(&this, scope, Ok(values))
    }
    /// The function threw. `error` has the `NSError` for the caller, or nothing.
    #[lith(receiver)]
    pub fn throw(this: Pinned<ObjcCall>, scope: &mut Scope<'_>, error: Pinned<ObjcValues>) -> lith::Result<()> {
        let error = error.get(scope)?.with_mut(scope, |v| v.one().ok())?;
        ObjcCall::finish(&this, scope, Err(error))
    }
}
