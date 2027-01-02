//! `winrt` and `wincom` of `lith:ffi`: the objects of Windows. Everything that they are made of is an interface of COM, which is a table
//! of functions, and a call is one entry of such a table. [`types`] says what a signature can have, [`callee`] where the values of a call
//! are that Windows makes, and `crate::winrt::call` where those go of a call that we make. The others need Windows:
//!
//! - `metadata` knows the Windows Runtime: the files in which Windows describes its own types. A method is found there by its name, and
//!   what the program declared is compared with it. It also computes the identifiers of generic interfaces.
//! - `shape` has the types as they are in memory, and `value` writes and reads them.
//! - `runtime` has references to objects, calls, and operations that end later. `implement` makes objects that Windows calls: collections
//!   from here, and functions of the program through `callback`.
//!
//! An interface of classic COM has no description at run time, so nothing can be compared there: the program says which entry it means.
pub mod callee;
pub mod types;

#[cfg(windows)]
pub mod callback;
#[cfg(windows)]
mod implement;
#[cfg(windows)]
mod metadata;
#[cfg(windows)]
pub mod runtime;
#[cfg(windows)]
mod shape;
#[cfg(windows)]
mod value;
#[cfg(windows)]
mod variant;
#[cfg(not(windows))]
mod absent;
#[cfg(not(windows))]
pub use absent::{callback, runtime};

use runtime::Reference;
use std::sync::{mpsc, Arc};
use std::time::Duration;
use types::{Signature, Type};

/// A value on its way. What it has to be follows from the type that goes with it.
#[derive(Clone, Debug)]
pub enum Value {
    /// A null pointer, and the result of `void`
    Null,
    Boolean(bool),
    Number(f64),
    /// An integer of 64 bits, or an address. One without a sign has its bits here; the type says which it is.
    Long(i64),
    Text(Vec<u16>),
    Bytes(Vec<u8>),
    Object(Reference),
    /// The items of an array or a collection; the fields of a struct; the key and the value of a pair; for a pointer to one value that value, or
    /// nothing; the number of the type and the value of a VARIANT.
    List(Vec<Value>),
}

#[derive(Debug)]
pub enum Fail {
    /// An HRESULT that says failure, and what Windows says of it
    Result(i32, String),
    /// A value or a declaration of a wrong type
    Type(String),
    /// Something that is not there
    Missing(String),
}
pub type Result<T> = std::result::Result<T, Fail>;

/// The program that functions belong to: one isolate.
pub trait Program: Send + Sync {
    /// Runs the function now, on the thread of the program. Gives the call back when that thread is not inside a call to Windows.
    fn run(&self, asked: Asked) -> std::result::Result<(), Asked>;
    /// Has the program run it when it gets there.
    fn post(&self, asked: Asked);
    /// Nobody can call the functions any more.
    fn collected(&self, id: u64);
}
/// The result and what is written through the pointers among the arguments, or the HRESULT and the message of what the function threw.
pub type Answer = std::result::Result<Vec<Value>, (i32, String)>;
/// A call that waits for an answer. Dropping it tells the caller that none will come.
#[derive(Debug)]
pub struct Asked {
    pub id: u64,
    pub method: u32,
    pub values: Vec<Value>,
    pub answer: mpsc::Sender<Answer>,
}
/// A function of the program.
#[derive(Debug)]
pub struct Function {
    /// The name that metadata has for the method. The function of a delegate has none, and with COM it is for messages only.
    pub name: String,
    /// With COM, the entry in the table
    pub slot: Option<usize>,
    pub signature: Signature,
    /// See [`Entry::direct`].
    pub direct: bool,
    /// How long another thread waits. None: it does not, and there is no result.
    pub patience: Option<Duration>,
    /// The result after that time.
    pub otherwise: Option<Value>,
}
/// An interface of classic COM, and all that it extends.
#[derive(Clone, Debug)]
pub struct Interface { pub name: Arc<str>, pub ids: Vec<crate::winrt::Guid> }
/// A method of one.
#[derive(Debug)]
pub struct Entry {
    pub interface: Interface,
    pub slot: usize,
    pub signature: Signature,
    /// It returns its result. Every other one returns an HRESULT, and writes its result through its last argument.
    pub direct: bool,
}
/// What is looked for in the metadata.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind { Method, Static, Constructor }
impl Kind {
    pub fn of(number: u32) -> Option<Kind> { [Kind::Method, Kind::Static, Kind::Constructor].get(number as usize).copied() }
}
/// An operation of the Windows Runtime, and how its end is read.
pub type Operation = Arc<Type>;
