//! Where a debugger hangs into the UI of a program. Everything here is ordinary code: a program without a debugger has no table, so its
//! slots stay empty, and each place that asks one costs a comparison with null. What a debugger does stands in its own unit
//! (`inspect`), which nothing outside it names.
//!
//! A slot is filled when its structure is made, never in a frame: `SessionUi` and `Comp` have the probe of their session, a
//! `LapisCompositor` that of its document, which is there only with the managed exports (feature `rt`).
use crate::compositor::Comp;
#[cfg(feature = "rt")]
use crate::ui::{semantics::Semantics, tree::Ui};
#[cfg(feature = "rt")]
use std::ptr::NonNull;
use std::{any::Any, sync::{Arc, OnceLock}};

/// The one table of a debugger.
pub struct Probes {
    /// Once for each session. T0 and the threads of the platform use it.
    pub session: fn() -> Arc<dyn SessionProbe>,
    /// Once for each `LapisCompositor`, on T1.
    #[cfg(feature = "rt")]
    pub document: fn() -> Box<dyn DocumentProbe>,
}
static PROBES: OnceLock<&'static Probes> = OnceLock::new();

/// Before `main` runs any of the program. What exists already does not see a table that comes later.
pub fn register(probes: &'static Probes) {
    assert!(PROBES.set(probes).is_ok(), "lapis: a debugger is registered already");
}
fn table() -> Option<&'static Probes> {
    // Both kinds of the runtime are built from this source still. The one with the debugger has it from the start.
    #[cfg(lith_inspect)]
    PROBES.get_or_init(|| &crate::inspect::PROBES);
    PROBES.get().copied()
}
#[cfg(feature = "rt")]
pub(crate) fn document() -> Option<Box<dyn DocumentProbe>> {
    table().map(|p| (p.document)())
}

/// The slot of a session, filled when the session gets its UI.
pub struct SessionSlot(pub Option<Arc<dyn SessionProbe>>);
impl Default for SessionSlot {
    fn default() -> Self { Self(table().map(|p| (p.session)())) }
}

/// What happens in a session, told where it happens. Every method runs in programs that nobody looks at, so it has to find that out first.
pub trait SessionProbe: Any + Send + Sync {
    /// T0, after input and animation, before it decides whether there is anything to draw. True: draw.
    fn frame(&self, comp: &mut Comp) -> bool;
    /// T0: the pixels of the next frame are wanted, `visible`: of a window that can be seen.
    fn wants_pixels(&self, visible: bool) -> bool;
    /// T0, when the scene is drawn: what goes on top of it.
    fn drawn(&self, comp: &mut Comp, windowed: bool);
    /// T0, after the frame was presented. `pixels`: they can be read back.
    fn presented(&self, comp: &mut Comp, pixels: bool);
    /// T0, after every frame: how long it took.
    fn frame_time(&self, us: f64);
    /// T0, a sample of the platform's pointer. True: it is not for the program.
    fn pointer(&self, phase: u32, x: f64, y: f64) -> bool;
    /// T0, a key of the platform on its way to T1. `flags`: modifiers and routing.
    fn key(&self, kind: u32, id: u64, flags: u32);
}

/// What happens to the document of a `LapisCompositor`. All on T1.
#[cfg(feature = "rt")]
pub trait DocumentProbe: Any {
    /// The program made this node, in the statement that runs.
    fn created(&mut self, host: &Arc<lapis_host::session::WindowHostEndpoint>, node: i64);
    /// The program gave this node its class.
    fn styled(&mut self, host: &Arc<lapis_host::session::WindowHostEndpoint>, node: i64);
    fn cursor(&self, kind: u32);
    fn before_layout(&self, ui: &mut Ui);
    /// Events for the program that no platform sent.
    fn input(&self, events: &mut crate::segments::EventSeg);
    /// There is a new scene, which `source` can read until the probe is dropped.
    fn scene(&mut self, host: &Arc<lapis_host::session::WindowHostEndpoint>, ui: &Ui, source: NonNull<dyn Source>);
    /// The scene went to T0 with this number.
    fn committed(&self, seq: u64);
}

/// The document as a debugger reads it between two statements of the program.
#[cfg(feature = "rt")]
pub struct Scene<'a> {
    pub ui: &'a Ui,
    pub root: i64,
    pub semantics: Option<&'a Semantics>,
    pub session: Option<&'a crate::bindings::compositor::Session>,
    pub probe: Option<&'a dyn DocumentProbe>,
}
#[cfg(feature = "rt")]
pub trait Source {
    fn scene(&self) -> Scene<'_>;
}

/// The way into a probe: out of line, for no program that somebody uses goes there.
#[cold]
#[inline(never)]
pub(crate) fn cold<R>(f: impl FnOnce() -> R) -> R { f() }
