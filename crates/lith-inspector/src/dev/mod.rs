//! TC-A0 target-side domains and wire types.
mod resources;
pub(crate) mod rpc;
pub use crate::ui::{locate, set_locator, source_line, Location, Locator};
pub use lith_dev_transport::{cbor::Value, transport::MAX_BODY};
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
pub struct Command<'a> {
    pub id: u64,
    pub owner: &'a str,
    pub method: &'a str,
    pub params: Value<'a>,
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

pub trait UiDomains: ResourceSnapshots {
    fn command(&mut self, request: &Command<'_>, events: &mut Vec<Event<'static>>) -> Reply;
    fn sync(&mut self, events: &mut Vec<Event<'static>>);
    fn disconnect(&mut self, owner: &str);
}

thread_local! {
    static UI: RefCell<Option<Box<dyn UiDomains>>> = const { RefCell::new(None) };
    static SINK: RefCell<Option<Arc<dyn EventSink>>> = const { RefCell::new(None) };
}

pub fn register(domains: Box<dyn UiDomains>) {
    UI.with(|ui| ui.replace(Some(domains)));
}

pub fn unregister() {
    let _ = UI.try_with(|ui| ui.take());
}

pub fn registered() -> bool {
    UI.with_borrow(Option::is_some)
}

/// Freeze T1 first, then take only the matching immutable T0 publication.
/// No UI and a temporarily unavailable T0 publication are distinct states.
pub fn resource_snapshot() -> Result<Option<Snapshot>, SnapshotError> {
    UI.with_borrow(|ui| {
        let Some(provider) = ui.as_ref() else {
            return Ok(None);
        };
        let t1 = provider.t1_images();
        let t0 = provider.t0_textures(t1.scene_seq);
        merge(&t1, t0.as_deref()).map(Some)
    })
}

pub fn command(request: &Command<'_>, events: &mut Vec<Event<'static>>) -> Option<Reply> {
    UI.with_borrow_mut(|ui| Some(ui.as_mut()?.command(request, events)))
}

pub fn sync(events: &mut Vec<Event<'static>>) {
    UI.with_borrow_mut(|ui| {
        if let Some(ui) = ui {
            ui.sync(events);
        }
    });
}

pub fn disconnect(owner: &str) {
    UI.with_borrow_mut(|ui| {
        if let Some(ui) = ui {
            ui.disconnect(owner);
        }
    });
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
