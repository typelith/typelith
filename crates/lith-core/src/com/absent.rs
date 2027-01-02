//! What a system that is not Windows has in the place of its objects: nothing can be found here, so nothing can be called.
#![allow(clippy::needless_pass_by_value)]

const NONE: &str = "There is no Windows Runtime and no COM on this system: winrt and wincom work on Windows";

pub mod runtime {
    use super::super::types::{Signature, Type};
    use super::super::{Entry, Fail, Interface, Kind, Operation, Result, Value};

    pub(super) fn none<T>() -> Result<T> { Err(Fail::Missing(super::NONE.into())) }
    /// There is no value of it.
    #[derive(Clone, Copy, Debug)]
    enum Never {}

    #[derive(Clone, Debug)]
    pub struct Reference(Never);
    impl Reference {
        pub fn at(_: u64, _: bool, _: &Type) -> Result<Option<Reference>> { none() }
        pub fn make(_: &Type, _: &Value) -> Result<Reference> { none() }
        pub fn convert(&self, _: &Type) -> Result<Value> { match self.0 {} }
        pub fn address(&self) -> u64 { match self.0 {} }
        pub fn is_same(&self, _: &Reference) -> Result<bool> { match self.0 {} }
        pub fn class_name(&self) -> Result<String> { match self.0 {} }
        pub fn text(&self) -> Result<Option<Vec<u16>>> { match self.0 {} }
    }
    pub struct Member(Never);
    impl Member {
        pub fn named(_: &Type, _: &str, _: &Signature, _: Kind) -> Result<Member> { none() }
        pub fn entry(_: &Entry) -> Result<Member> { none() }
        pub fn call(&self, _: &[Value]) -> Result<Vec<Value>> { match self.0 {} }
    }
    pub fn exists(_: &Type) -> bool { false }
    pub fn create(_: &str, _: u32, _: &Interface) -> Result<Reference> { none() }
    pub fn on_main(_: impl FnOnce() + Send + 'static) -> Result<()> { none() }
    pub type Done = Box<dyn FnOnce(Result<Vec<Value>>) + Send>;
    pub fn finish(_: &Reference, _: &Operation, _: bool, done: Done) { done(none()) }
    pub fn progress(_: &Reference, _: &Operation, _: Reference, _: bool, done: Done) { done(none()) }
    pub fn cancel(_: &Reference, _: bool, done: Done) { done(none()) }
}

pub mod callback {
    use super::super::types::Type;
    use super::super::{Function, Interface, Program, Result};
    use super::runtime::{none, Reference};
    use std::sync::Arc;

    pub fn forget(_: u64) {}
    pub fn forget_all(_: &Arc<Program>) {}
    pub fn delegate(_: Arc<Program>, _: &Type, _: Function) -> Result<(u64, Reference)> { none() }
    pub fn implement(_: Arc<Program>, _: &Type, _: Vec<Function>) -> Result<(u64, Reference)> { none() }
    pub fn implement_entries(_: Arc<Program>, _: &Interface, _: Vec<Function>) -> Result<(u64, Reference)> { none() }
}
