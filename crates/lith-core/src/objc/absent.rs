//! What a system without an Objective-C runtime has in the place of one: nothing can be found here, so nothing can be called.
#![allow(clippy::needless_pass_by_value)]

const NONE: &str = "There is no Objective-C runtime on this system: objc works on macOS and iOS";

pub mod runtime {
    use super::super::types::{Signature, Type};
    use super::super::{Fail, Result, Value};
    use std::sync::Arc;

    pub(super) fn none<T>() -> Result<T> {
        Err(Fail::Missing(super::NONE.into()))
    }
    /// There is no value of it.
    #[derive(Clone, Copy, Debug)]
    enum Never {}

    #[derive(Clone, Debug)]
    pub struct Reference(Never);
    impl Reference {
        pub fn address(&self) -> u64 { match self.0 {} }
        pub fn is_same(&self, _: &Reference) -> bool { match self.0 {} }
        pub fn class_name(&self) -> String { match self.0 {} }
        pub fn responds(&self, _: &str) -> Result<bool> { match self.0 {} }
        pub fn description(&self) -> Result<Vec<u16>> { match self.0 {} }
        pub fn convert(&self, _: &Type) -> Result<Value> { match self.0 {} }
        pub fn make(_: &Type, _: &Value) -> Result<Reference> { none() }
        pub fn at(_: u64, _: bool) -> Option<Reference> { None }
    }
    #[derive(Clone, Debug)]
    pub struct Class { never: Never, pub name: Arc<str> }
    impl Class {
        pub fn find(_: &str) -> Result<Class> { none() }
        pub fn object(&self) -> Reference { match self.never {} }
        pub fn property(&self, _: &str, _: bool) -> (Option<String>, Option<String>) { match self.never {} }
    }
    #[derive(Clone, Debug)]
    pub struct Protocol { _never: Never, pub name: Arc<str> }
    impl Protocol {
        pub fn find(_: &str) -> Result<Option<Protocol>> { none() }
    }
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Kind { Method, Static, Init, Super }
    impl Kind {
        pub fn of(number: u32) -> Option<Kind> { [Kind::Method, Kind::Static, Kind::Init, Kind::Super].get(number as usize).copied() }
    }
    #[derive(Debug)]
    pub struct Member(Never);
    impl Member {
        pub fn new(_: Option<Class>, _: &str, _: &str, _: Signature, _: Kind) -> Result<Member> { none() }
        pub fn call(&self, _: &[Value]) -> Result<Vec<Value>> { match self.0 {} }
    }
    #[derive(Debug)]
    pub struct Callable(Never);
    impl Callable {
        pub fn new(_: Signature) -> Result<Callable> { none() }
        pub fn call(&self, _: &Reference, _: &[Value]) -> Result<Vec<Value>> { match self.0 {} }
    }
    #[derive(Debug)]
    pub struct Exported(Never);
    impl Exported {
        pub fn find(_: &str, _: Signature, _: bool) -> Result<Exported> { none() }
        pub fn call(&self, _: &[Value]) -> Result<Vec<Value>> { match self.0 {} }
    }
    pub fn load(_: &str) -> Result<()> { none() }
    pub fn constant(_: &str, _: &Type) -> Result<Value> { none() }
    pub fn on_main(_: impl FnOnce() + Send + 'static) -> Result<()> { none() }
}

pub mod callback {
    use super::super::{Function, Program, Result};
    use super::runtime::{none, Class, Protocol, Reference};
    use std::sync::Arc;

    pub fn forget(_: u64) {}
    pub fn forget_all(_: &Arc<dyn Program>) {}
    pub fn block(_: Arc<dyn Program>, _: Function) -> Result<(u64, Reference)> { none() }
    pub fn implement(_: Arc<dyn Program>, _: &[Protocol], _: Vec<Function>) -> Result<(u64, Reference)> { none() }
    pub fn extend(_: Arc<dyn Program>, _: &Class, _: Option<&str>, _: &[Protocol], _: Vec<Function>) -> Result<(u64, Class)> { none() }
}
