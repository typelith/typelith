//! `objc` of `lith:ffi`: the Objective-C runtime. [`types`] says what a signature means, [`abi`] where its values go in a call, and
//! [`runtime`], [`value`] and [`callback`] do the rest with the help of objc2. The first two are on every system, so that they are
//! tested on every processor; the others are on those of Apple, and elsewhere [`absent`] says that there is no such runtime.
//!
//! Every value is compared with the type that it was declared with, and every declaration with what the runtime knows of the method,
//! before anything is called.
pub mod abi;
pub mod types;

#[cfg(target_vendor = "apple")]
pub mod callback;
#[cfg(target_vendor = "apple")]
pub mod runtime;
#[cfg(target_vendor = "apple")]
mod value;
#[cfg(not(target_vendor = "apple"))]
mod absent;
#[cfg(not(target_vendor = "apple"))]
pub use absent::{callback, runtime};

use runtime::Reference;
use std::sync::mpsc;
use std::time::Duration;
use types::Signature;

/// A value on its way. What it has to be follows from the type that goes with it.
#[derive(Clone, Debug)]
pub enum Value {
    /// nil, NULL, and the result of `void`
    Null,
    Boolean(bool),
    Number(f64),
    /// An integer of 64 bits. One without a sign, and an address, has its bits here; the type says which it is.
    Long(i64),
    /// An `NSNumber` above the range of `Long`
    Unsigned(u64),
    Text(Vec<u16>),
    Bytes(Vec<u8>),
    Object(Reference),
    /// The items of an array or a set; the keys and values of a dictionary in turn; the fields of a struct. For a pointer to one value it
    /// has that value, or nothing. An `NSError` has the object, its domain, code and message, and the error below it or null; one to be
    /// made has the domain, the code and the message.
    List(Vec<Value>),
}

#[derive(Debug)]
pub enum Fail {
    /// An `NSError`, as a [`Value::List`]
    Error(Value),
    /// An `NSException`: the object, its name and its reason
    Exception(Reference, Vec<u16>, Vec<u16>),
    /// A value or a declaration of a wrong type
    Type(String),
    /// Something that is not there
    Missing(String),
}
pub type Result<T> = std::result::Result<T, Fail>;

/// The program that functions belong to: one isolate.
pub trait Program: Send + Sync {
    /// Runs the function now, on the thread of the program. Gives the call back when that thread is not inside a call to Objective-C.
    fn run(&self, asked: Asked) -> std::result::Result<(), Asked>;
    /// Has the program run it when it gets there.
    fn post(&self, asked: Asked);
    /// Nobody can call the functions any more.
    fn collected(&self, id: u64);
}
/// The result and the values behind the pointers among the arguments, or that the function threw, with the `NSError` for the caller if
/// there is one.
pub type Answer = std::result::Result<Vec<Value>, Option<Value>>;
/// A call that waits for an answer. Dropping it tells the caller that none will come.
#[derive(Debug)]
pub struct Asked {
    pub id: u64,
    pub method: u32,
    /// The object itself when the function belongs to a class, then the arguments.
    pub values: Vec<Value>,
    pub answer: mpsc::Sender<Answer>,
}
/// A function for a method, or for a block, which has no selector.
#[derive(Debug)]
pub struct Function {
    pub selector: String,
    pub signature: Signature,
    /// How long another thread waits. None: it does not, and there is no result.
    pub patience: Option<Duration>,
    /// The result after that time.
    pub otherwise: Option<Value>,
}
