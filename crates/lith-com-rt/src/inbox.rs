//! Calls from Windows to functions of the program.
use crate::failure;
use crate::types::{signature, ComInterface, ComType, ComTypes};
use crate::values::{ComObject, ComValues};
use lith::{Error, Pinned, Port, Scope};
use lith_core::kernel::{reenter, Immediate};
use lith_core::com::runtime::Reference;
use lith_core::com::{callback, Answer, Asked, Function, Program, Value};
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
pub struct ComInbox {
    queue: Arc<Queue>,
}
impl Drop for ComInbox {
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
        let patience = (patience >= 0.).then(|| Duration::from_millis(patience as u64));
        this.get(scope)?.with_mut(scope, |f| f.functions.push(Function { name, slot: usize::try_from(slot).ok(), signature, direct, patience, otherwise }))
    }
}
impl ComFunctions {
    fn take(scope: &mut Scope<'_>, functions: &Pinned<ComFunctions>) -> lith::Result<Vec<Function>> {
        functions.get(scope)?.with_mut(scope, |f| std::mem::take(&mut f.functions))
    }
}

#[lith::methods]
impl ComInbox {
    pub fn open(scope: &mut Scope<'_>, receive: Port<u32>) -> lith::Result<ComInbox> {
        // it keeps the program running only while the program says so
        receive.set_referenced(scope, false)?;
        Ok(ComInbox { queue: Arc::new(Queue { waiting: Mutex::default(), port: Mutex::new(receive) }) })
    }
    /// Whether the program keeps running to receive calls.
    #[lith(receiver)]
    pub fn keep_running(this: Pinned<ComInbox>, scope: &mut Scope<'_>, keep: bool) -> lith::Result<()> {
        let port = this.get(scope)?.with(scope, |i| i.queue.port.lock().clone())?;
        port.set_referenced(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<ComCall> {
        Some(match self.queue.take(ticket)? {
            Event::Call(a) => ComCall { id: a.id, method: a.method as i32, values: a.values, answer: Some(a.answer) },
            Event::Collected(id) => ComCall { id, method: -1, values: Vec::new(), answer: None },
        })
    }
    /// A delegate for the one function.
    #[lith(receiver)]
    pub fn delegate(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComType>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
        let of = ComType::get(scope, &of)?;
        let function = ComFunctions::take(scope, &functions)?.pop().ok_or_else(|| Error::Message("lith: com: a delegate needs a function".into()))?;
        callback::delegate(program, &of, function).map(ComHandler::new).map_err(failure)
    }
    /// An object with an interface of the Windows Runtime.
    #[lith(receiver)]
    pub fn implement(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComType>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
        let (of, functions) = (ComType::get(scope, &of)?, ComFunctions::take(scope, &functions)?);
        callback::implement(program, &of, functions).map(ComHandler::new).map_err(failure)
    }
    /// An object with an interface of classic COM.
    #[lith(receiver)]
    pub fn implement_entries(this: Pinned<ComInbox>, scope: &mut Scope<'_>, of: Pinned<ComInterface>, functions: Pinned<ComFunctions>) -> lith::Result<ComHandler> {
        let program: Arc<dyn Program> = this.get(scope)?.with(scope, |i| i.queue.clone())?;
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
    id: u64,
    method: i32,
    values: Vec<Value>,
    answer: Option<mpsc::Sender<Answer>>,
}
impl ComCall {
    fn finish(this: &Pinned<ComCall>, scope: &mut Scope<'_>, answer: Answer) -> lith::Result<()> {
        this.get(scope)?.with_mut(scope, |c| {
            if let Some(caller) = c.answer.take() {
                // one that stopped waiting has its answer already
                let _ = caller.send(answer);
            }
        })
    }
}
#[lith::methods]
impl ComCall {
    /// The `id` of its [`ComHandler`].
    pub fn id(&self) -> f64 {
        self.id as f64
    }
    /// The index of the method; -1: no call, but nobody can call these functions any more.
    pub fn method(&self) -> i32 {
        self.method
    }
    pub fn values(&mut self) -> ComValues {
        ComValues::of(std::mem::take(&mut self.values))
    }
    /// The result, if the method has one, and then the values behind its pointers.
    #[lith(receiver)]
    pub fn answer(this: Pinned<ComCall>, scope: &mut Scope<'_>, result: Pinned<ComValues>) -> lith::Result<()> {
        let values = result.get(scope)?.with_mut(scope, ComValues::take_all)?;
        ComCall::finish(&this, scope, Ok(values))
    }
    /// The function threw, or the program has no function any more. The caller gets this HRESULT and text.
    #[lith(receiver)]
    pub fn throw(this: Pinned<ComCall>, scope: &mut Scope<'_>, code: i32, text: String) -> lith::Result<()> {
        ComCall::finish(&this, scope, Err((code, text)))
    }
}
