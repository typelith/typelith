//! Main's one session table. A session is everything Main knows about one editable: its [`EditCore`] (text,
//! selection, preedit, undo, geometry), the read model it publishes, the rich surface's leaf index and rules
//! (implicit for a single text leaf), the iOS session view, and the keyboard traits. Every platform IME —
//! macOS `NSTextInputClient`, iOS `UITextInput`, Android `InputConnection`, Windows TSF / IMM32, Wayland
//! text-input-v3 / XIM — is a stateless translation over this one table (surface.rs, ios.rs, lapis-host).

use crate::core::EditCore;
use crate::handles::{EditSessionId, HandlePool};
use crate::ios::{IosView, Traits};
use crate::platform::EditSnapshot;
use crate::rich::Editable;
use std::collections::HashMap;
use std::sync::Arc;

/// A single-leaf surface needs no run index: its offsets are core offsets.
/// Virtual sessions without UI handles use the null block and leaf.
#[derive(Debug)]
pub enum EditableSurface {
    Field { block: i64, leaf: i64 },
    Document(Box<Editable>),
}
impl EditableSurface {
    pub fn document(&self) -> Option<&Editable> {
        match self { Self::Document(s) => Some(s), Self::Field { .. } => None }
    }
    pub fn document_mut(&mut self) -> Option<&mut Editable> {
        match self { Self::Document(s) => Some(s), Self::Field { .. } => None }
    }
}

pub struct EditSession {
    pub core: EditCore,
    /// The immutable read model T1 reads (sessions Main owns; `None` for virtual / script sessions).
    pub(crate) snapshot: Option<Arc<EditSnapshot>>,
    pub surface: EditableSurface,
    /// The iOS session view (active, resident or static); `None` off iOS and before the view opens.
    pub view: Option<IosView>,
    pub traits: Traits,
}

impl EditSession {
    fn new(core: EditCore) -> Self {
        Self { core, snapshot: None, surface: EditableSurface::Field { block: 0, leaf: 0 }, view: None, traits: Traits::default() }
    }
    /// After a change to the core: a rich surface turns the core's batch into leaf mutations; a plain field's batch
    /// stays on the core for the platform to queue to T1. Returns whether a plain batch is pending.
    pub(crate) fn settle(&mut self) -> bool {
        match self.surface.document_mut() {
            Some(s) => {
                s.capture(&mut self.core);
                false
            }
            None => self.core.has_pending_batch(),
        }
    }
}

#[derive(Default)]
pub struct EditSessionTable {
    sessions: HashMap<u64, EditSession>,
    ids: HandlePool<EditSessionId>,
}

impl EditSessionTable {
    pub fn insert(&mut self, core: EditCore) -> u64 {
        let sid = self.ids.allocate().expect("lapis: edit sessions exhausted").raw();
        self.sessions.insert(sid, EditSession::new(core));
        sid
    }
    pub fn remove(&mut self, sid: u64) -> Option<EditSession> {
        let s = self.sessions.remove(&sid)?;
        let handle = EditSessionId::from_number(sid as f64).expect("live edit session");
        assert!(self.ids.release(handle));
        Some(s)
    }
    pub fn get(&self, sid: u64) -> Option<&EditSession> {
        self.sessions.get(&sid)
    }
    pub fn get_mut(&mut self, sid: u64) -> Option<&mut EditSession> {
        self.sessions.get_mut(&sid)
    }
    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut EditSession> {
        self.sessions.values_mut()
    }
}
