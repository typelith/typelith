//! A foreign runtime calls functions of the program, from any thread: what is the same for Java, Objective-C and Windows.
//!
//! Functions have a number in a [`Registry`], with the [`Caller`] that leads to their [`Program`], and the program takes each call from there
//! by a ticket. `V` is a value of the foreign runtime, and `A` what a function answers.
use crate::kernel::{reenter, Immediate, Port, Result, Scope};
use crate::seat::Seat;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// A call on its way to the program. Its caller hears that no answer will come when this is dropped without one.
#[derive(Debug)]
pub struct Call<V, A> {
    /// The number of the functions
    pub id: u64,
    /// The index of the function; -1: no call, but nobody can call these functions any more.
    pub method: i32,
    pub values: Vec<V>,
    answer: Option<mpsc::Sender<A>>,
}
impl<V, A> Call<V, A> {
    pub fn finish(&mut self, answer: A) {
        if let Some(caller) = self.answer.take() {
            // one that stopped waiting has its answer already
            let _ = caller.send(answer);
        }
    }
}

struct Waiting<V, A> {
    last: u32,
    calls: HashMap<u32, Call<V, A>>,
}
/// The program that functions belong to: one isolate, and what it has to take.
pub struct Program<V, A> {
    waiting: Mutex<Waiting<V, A>>,
    port: Mutex<Port<u32>>,
}
impl<V, A> Program<V, A> {
    /// `receive` gets the ticket of each call. It keeps the program running only while the program says so.
    pub fn open(scope: &mut Scope<'_>, receive: Port<u32>) -> Result<Arc<Self>> {
        receive.set_referenced(scope, false)?;
        Ok(Arc::new(Program { waiting: Mutex::new(Waiting { last: 0, calls: HashMap::new() }), port: Mutex::new(receive) }))
    }
    pub fn keep_running(&self, scope: &mut Scope<'_>, keep: bool) -> Result<()> {
        let port = self.port.lock().clone();
        port.set_referenced(scope, keep)
    }
    pub fn take(&self, ticket: u32) -> Option<Call<V, A>> {
        self.waiting.lock().calls.remove(&ticket)
    }
    /// The program takes no more: the callers that wait hear that there is no answer.
    pub fn end(&self) {
        let calls = std::mem::take(&mut self.waiting.lock().calls);
        drop(calls); // outside the lock: what it holds may have objects to release
    }

    fn put(&self, call: Call<V, A>) -> u32 {
        let mut w = self.waiting.lock();
        while { w.last = w.last.wrapping_add(1); w.calls.contains_key(&w.last) } {}
        let ticket = w.last;
        w.calls.insert(ticket, call);
        ticket
    }
    /// Runs the function now, on the thread of the program. Gives the call back when that thread is not inside a call to the foreign runtime.
    fn run(&self, call: Call<V, A>) -> std::result::Result<(), Call<V, A>> {
        let ticket = self.put(call);
        let ran = reenter(&[Immediate::Number(ticket.into())]).is_some();
        // taken, unless nothing ran or the program is out of stack; then the caller hears that there is no answer
        match self.take(ticket) {
            Some(call) if !ran => Err(call),
            _ => Ok(()),
        }
    }
    /// Has the program run it when it gets there.
    fn post(&self, call: Call<V, A>) {
        // the lock is held until the ticket is posted, so calls arrive in their order
        let port = self.port.lock();
        port.post(self.put(call));
    }
}

/// How long a caller waits, from milliseconds; -1 for one that does not, whose function has no result.
pub fn patience(milliseconds: f64) -> Option<Duration> {
    (milliseconds >= 0.).then(|| Duration::from_millis(milliseconds as u64))
}
/// Why there is no answer.
pub(crate) enum Silence {
    /// The program has the call, and the caller does not wait
    Posted,
    /// The thread of the program called while it was not inside a call to the foreign runtime
    Outside,
    /// The function ran and gave none
    Unanswered,
    /// The program has ended
    Ended,
    /// The time is over. The text says what the thread of the program is inside of, and is for the end of a sentence.
    Late(String),
}
/// The way from a foreign runtime to functions of one thread of the program.
pub(crate) struct Caller<V, A> {
    program: Arc<Program<V, A>>,
    seat: Arc<Seat>,
}
impl<V, A> Caller<V, A> {
    /// On the thread of the program.
    pub(crate) fn new(program: Arc<Program<V, A>>) -> Self {
        Caller { program, seat: Seat::of_functions() }
    }
    pub(crate) fn is_of(&self, program: &Arc<Program<V, A>>) -> bool {
        Arc::ptr_eq(&self.program, program)
    }
    /// The program does not take calls of these functions any more: the callers that wait hear that there is no answer.
    pub(crate) fn forget(&self, id: u64) {
        let calls: Vec<_> = self.program.waiting.lock().calls.extract_if(|_, call| call.id == id).collect();
        drop(calls); // outside the lock: what it holds may have objects to release
    }
    /// Nobody can call the functions any more.
    pub(crate) fn collected(&self, id: u64) {
        self.program.post(Call { id, method: -1, values: Vec::new(), answer: None });
    }
    /// A call on the thread of the program runs at once. On any other thread the caller waits, and never longer than `limit`, because the
    /// thread of the program may itself wait for that caller. `later`: a call that cannot run at once may do so when the program gets there.
    pub(crate) fn ask(&self, id: u64, method: u32, values: Vec<V>, limit: Option<Duration>, later: bool) -> std::result::Result<A, Silence> {
        let (answer, answered) = mpsc::channel();
        let call = Call { id, method: method as i32, values, answer: Some(answer) };
        if self.seat.is_current() {
            return match self.program.run(call) {
                Ok(()) => answered.try_recv().map_err(|_| Silence::Unanswered),
                Err(call) if later => {
                    self.program.post(call);
                    Err(Silence::Posted)
                }
                Err(_) => Err(Silence::Outside),
            };
        }
        self.program.post(call);
        answered.recv_timeout(limit.ok_or(Silence::Posted)?).map_err(|e| match e {
            mpsc::RecvTimeoutError::Disconnected => Silence::Ended,
            mpsc::RecvTimeoutError::Timeout => Silence::Late(self.seat.call().map_or_else(String::new, |call| format!("; its thread is inside {call}, which should have thread: \"pool\" if it waits for this"))),
        })
    }
}

/// What the foreign runtime can call, by number. What is taken out is dropped outside the lock: it may have objects to release.
pub(crate) struct Registry<T>(Mutex<(u64, Option<HashMap<u64, Arc<T>>>)>);
impl<T> Registry<T> {
    pub(crate) const fn new() -> Self {
        Registry(Mutex::new((0, None)))
    }
    /// A number for [`Registry::insert`]
    pub(crate) fn number(&self) -> u64 {
        let mut r = self.0.lock();
        r.0 += 1;
        r.0
    }
    pub(crate) fn insert(&self, id: u64, entry: T) {
        self.0.lock().1.get_or_insert_default().insert(id, Arc::new(entry));
    }
    pub(crate) fn add(&self, entry: T) -> u64 {
        let id = self.number();
        self.insert(id, entry);
        id
    }
    pub(crate) fn get(&self, id: u64) -> Option<Arc<T>> {
        self.0.lock().1.as_ref().and_then(|all| all.get(&id).cloned())
    }
    pub(crate) fn remove(&self, id: u64) -> Option<Arc<T>> {
        self.0.lock().1.as_mut().and_then(|all| all.remove(&id))
    }
    pub(crate) fn numbers(&self, of: impl Fn(&T) -> bool) -> Vec<u64> {
        self.0.lock().1.iter().flatten().filter(|(_, e)| of(e)).map(|(id, _)| *id).collect()
    }
    pub(crate) fn remove_all(&self, gone: impl Fn(&T) -> bool) {
        let gone: Vec<_> = self.0.lock().1.iter_mut().flat_map(|all| all.extract_if(|_, e| gone(e))).collect();
        drop(gone);
    }
}
