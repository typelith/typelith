//! TC-A0 target-side domains and wire types.
mod queue;
#[cfg(feature = "lapis")]
mod resources;
pub(crate) mod rpc;
#[cfg(feature = "lapis")]
pub use crate::ui::*;
pub use lith_core::{cbor::Value, dev_link::MAX_BODY};
#[cfg(feature = "lapis")]
pub use resources::*;
use std::{borrow::Cow, cell::RefCell, sync::Arc};

#[derive(Debug, Clone, PartialEq)]
pub enum Owner<'a> {
    One(Cow<'a, str>),
    Many(Vec<Cow<'a, str>>),
    All,
}

impl From<&[String]> for Owner<'static> {
    fn from(ids: &[String]) -> Self {
        Self::Many(ids.iter().cloned().map(Cow::Owned).collect())
    }
}

#[derive(Debug)]
pub struct Event<'a> {
    pub owner: Owner<'a>,
    pub method: Cow<'a, str>,
    pub params: Value<'a>,
}

impl Event<'static> {
    pub fn new(owner: Option<&str>, method: &'static str, params: Value<'static>) -> Self {
        Self {
            owner: owner.map_or(Owner::All, |id| Owner::One(id.to_owned().into())),
            method: method.into(),
            params,
        }
    }
}

#[non_exhaustive]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum ErrorCode {
    Parse = -32700,
    InvalidRequest = -32600,
    UnknownMethod = -32601,
    InvalidParams = -32602,
    Internal = -32603,
    Refused = -32001,
    Unavailable = -32002,
    State = -32003,
    Threw = -32004,
}

#[derive(Debug)]
pub struct RpcError {
    pub code: ErrorCode,
    pub message: String,
    pub data: Option<Value<'static>>,
}

impl RpcError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }
}

pub type Reply = Result<Value<'static>, RpcError>;

/// The writer runs independently of T1. A send transfers one entire event.
pub trait EventSink: Send + Sync {
    fn send(&self, event: Event<'static>) -> Result<(), RpcError>;
}

thread_local! {
    static SINK: RefCell<Option<Arc<dyn EventSink>>> = const { RefCell::new(None) };
}

pub fn set_sink(sink: Option<Arc<dyn EventSink>>) {
    let _ = SINK.try_with(|s| s.replace(sink));
}

pub fn sink() -> Option<Arc<dyn EventSink>> {
    SINK.with_borrow(Clone::clone)
}

pub const VERSION: u64 = 1;
pub const CHUNK_SIZE: usize = 256 * 1024;
const _: () = assert!(CHUNK_SIZE < MAX_BODY);

#[cfg(test)]
mod tests;
