//! Windows calls functions of the program.
//!
//! A call on the thread of the program runs at once: that thread is inside a call to Windows. Any other thread waits for the program, and
//! never longer than the function says, because the thread of the program may itself wait for that very one. What a function throws goes to
//! its caller as an HRESULT, with the message.
use super::implement::{object, Answers, Table};
use super::metadata;
use super::runtime::Reference;
use super::shape::{Given, Method};
use super::types::{Signature, Type};
use super::{Answer, Asked, Entry, Fail, Function, Interface, Program, Result, Value};
use crate::seat::Seat;
use crate::winrt::E_FAIL;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// The caller hears of it, and an event of Windows then forgets the function.
const DISCONNECTED: i32 = 0x8001_0108_u32 as i32;
const TIMED_OUT: i32 = 0x8001_011f_u32 as i32;

struct Patience { label: Arc<str>, limit: Option<Duration>, otherwise: Option<Value>, void: bool }
struct Functions { id: u64, program: Mutex<Option<Arc<dyn Program>>>, seat: Arc<Seat>, methods: Vec<Patience> }
#[derive(Default)]
struct Registry { last: u64, all: Option<HashMap<u64, Arc<Functions>>> }
static REGISTRY: Mutex<Registry> = Mutex::new(Registry { last: 0, all: None });

fn register(program: Arc<dyn Program>, methods: Vec<Patience>) -> Arc<Functions> {
    let mut r = REGISTRY.lock();
    r.last += 1;
    let f = Arc::new(Functions { id: r.last, program: Mutex::new(Some(program)), seat: Seat::of_functions(), methods });
    r.all.get_or_insert_default().insert(f.id, f.clone());
    f
}
/// The functions are not called any more.
pub fn forget(id: u64) {
    let gone = REGISTRY.lock().all.as_mut().and_then(|a| a.remove(&id));
    if let Some(f) = gone { f.program.lock().take(); }
}
/// The program has ended.
pub fn forget_all(program: &Arc<dyn Program>) {
    let gone: Vec<_> = REGISTRY.lock().all.iter_mut().flat_map(|all| all.extract_if(|_, f| f.program.lock().as_ref().is_some_and(|p| Arc::ptr_eq(p, program)))).collect();
    for (_, f) in gone { f.program.lock().take(); }
}

/// The functions of one object. `of`: the number of the function for each method of each table.
struct Ours { functions: Arc<Functions>, of: Vec<Vec<Option<usize>>> }
impl Drop for Ours {
    fn drop(&mut self) {
        let program = self.functions.program.lock().clone();
        forget(self.functions.id);
        if let Some(program) = program { program.collected(self.functions.id) }
    }
}
impl Answers for Ours {
    fn answer(&self, table: usize, method: usize, values: Vec<Value>) -> Answer {
        let number = self.of[table][method].ok_or((crate::winrt::own::E_NOTIMPL, String::new()))?;
        let (f, m) = (&self.functions, &self.functions.methods[number]);
        let Some(program) = f.program.lock().clone() else { return Err((DISCONNECTED, format!("The program closed {}", m.label))) };
        let (answer, answered) = mpsc::channel();
        let asked = Asked { id: f.id, method: number as u32, values, answer };
        let nothing = |code: i32, why: String| match &m.otherwise {
            _ if m.void => Ok(Vec::new()),
            Some(v) => Ok(vec![v.clone()]),
            None => Err((code, why)),
        };
        let then = if m.void { "The caller goes on" } else if m.otherwise.is_some() { "The caller gets the value of otherwise" } else { "The caller gets an error" };
        if f.seat.is_current() {
            return match program.run(asked) {
                Ok(()) => answered.try_recv().unwrap_or_else(|_| {
                    eprintln!("lith: the program gave no answer to {}. {then}.", m.label);
                    nothing(E_FAIL, format!("The program gave no answer to {}", m.label))
                }),
                // releasing an object can call one, with nobody above who could run it at once
                Err(asked) if m.void => {
                    program.post(asked);
                    Ok(Vec::new())
                }
                Err(_) => {
                    eprintln!("lith: {} was called on the thread of the program while it was not inside a call to Windows. {then}.", m.label);
                    nothing(E_FAIL, format!("The program could not answer {}", m.label))
                }
            };
        }
        program.post(asked);
        let Some(limit) = m.limit else { return Ok(Vec::new()) };
        answered.recv_timeout(limit).unwrap_or_else(|e| {
            let why = if e == mpsc::RecvTimeoutError::Disconnected { format!("The program gave no answer to {}: it has ended", m.label) } else {
                let busy = f.seat.call().map_or_else(String::new, |call| format!("; its thread is inside {call}, which should have thread: \"pool\" if it waits for this"));
                format!("The program did not answer {} within {} ms{busy}", m.label, limit.as_millis())
            };
            eprintln!("lith: {why}. {then}.");
            nothing(TIMED_OUT, why)
        })
    }
}

fn make(program: Arc<dyn Program>, tables: Vec<Table>, of: Vec<Vec<Option<usize>>>, methods: Vec<Patience>) -> Result<(u64, Reference)> {
    let functions = register(program, methods);
    let id = functions.id;
    object(tables.into(), Box::new(Ours { functions, of })).map(|o| (id, o))
}
fn patience(f: Function, label: Arc<str>, outs: bool) -> Patience {
    Patience { label, limit: f.patience, otherwise: f.otherwise, void: *f.signature.result == Type::Void && !outs }
}
fn has_outs(signature: &Signature) -> bool { signature.arguments.iter().any(|a| matches!(**a, Type::Out(..))) }

/// A delegate for a function, and the number of the function.
pub fn delegate(program: Arc<dyn Program>, t: &Type, f: Function) -> Result<(u64, Reference)> {
    let (found, label): (_, Arc<str>) = (metadata::of_delegate(t, &f.signature, false)?, t.to_string().into());
    let table = Table::of(vec![found.id], 3, vec![Some(Method::of(&found, Some(&f.signature), label.clone())?)])?;
    let outs = has_outs(&f.signature);
    make(program, vec![table], vec![vec![Some(0)]], vec![patience(f, label, outs)])
}
/// An object that has an interface of the Windows Runtime, and those that it requires, with functions for their methods.
pub fn implement(program: Arc<dyn Program>, t: &Type, functions: Vec<Function>) -> Result<(u64, Reference)> {
    let (mut tables, mut of, mut used) = (Vec::new(), Vec::new(), vec![None; functions.len()]);
    for (i, methods) in metadata::tables(t)? {
        let mut numbers = Vec::new();
        let made = methods.iter().map(|(name, found)| {
            // several methods can have one name, and then the signature says which
            let all: Vec<_> = functions.iter().enumerate().filter(|(_, f)| f.name == *name).collect();
            let mine = all.iter().find(|(_, f)| metadata::is_of(found, &f.signature).is_ok());
            numbers.push(mine.map(|(n, _)| *n));
            let Some((n, f)) = mine else {
                let several = methods.iter().filter(|(other, _)| other == name).count() > 1;
                return match &all[..] {
                    [(_, f)] if !several => Err(Fail::Type(format!("{i}.{name}: {}", metadata::is_of(found, &f.signature).err().unwrap_or_default()))),
                    _ => Ok(None),
                };
            };
            let label: Arc<str> = format!("{i}.{name}").into();
            used[*n] = Some(label.clone());
            Method::of(found, Some(&f.signature), label).map(Some)
        }).collect::<Result<_>>()?;
        tables.push(Table::of(vec![metadata::id(&i)?], 6, made)?);
        of.push(numbers);
    }
    if tables.is_empty() { return Err(Fail::Type(format!("{t} is no interface"))) }
    let methods = functions.into_iter().zip(used).map(|(f, label)| {
        let label = label.ok_or_else(|| Fail::Type(format!("{t} has no {} with the signature {}", f.name, f.signature)))?;
        let outs = has_outs(&f.signature);
        Ok(patience(f, label, outs))
    }).collect::<Result<_>>()?;
    make(program, tables, of, methods)
}
/// An object that has an interface of classic COM, and those that it extends.
pub fn implement_entries(program: Arc<dyn Program>, interface: &Interface, functions: Vec<Function>) -> Result<(u64, Reference)> {
    let last = functions.iter().filter_map(|f| f.slot).max().unwrap_or(2);
    if last >= super::callee::ENTRIES { return Err(Fail::Type(format!("An interface with more than {} entries is not supported", super::callee::ENTRIES))) }
    let mut of = vec![None; last - 2];
    let (mut made, mut patient): (Vec<_>, Vec<_>) = ((0..last - 2).map(|_| None).collect(), Vec::new());
    for (n, f) in functions.into_iter().enumerate() {
        let slot = f.slot.filter(|s| *s > 2).ok_or_else(|| Fail::Type(format!("{} of {} needs its entry, which is 3 or more", f.name, interface.name)))?;
        let label: Arc<str> = format!("{} of {}", f.name, interface.name).into();
        if made[slot - 3].is_some() { return Err(Fail::Type(format!("{label} has an entry that another function has"))) }
        let method = Method::entry(&Entry { interface: interface.clone(), slot, signature: f.signature.clone(), direct: f.direct }, label.clone())?;
        let void = matches!(method.result, Given::Nothing) && !has_outs(&f.signature);
        made[slot - 3] = Some(method);
        of[slot - 3] = Some(n);
        patient.push(Patience { void, ..patience(f, label, false) });
    }
    make(program, vec![Table::of(interface.ids.clone(), 3, made)?], vec![of], patient)
}
