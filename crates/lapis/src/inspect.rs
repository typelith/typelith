//! CDP inspector: the unit that a program has only with a debugger. It hangs into the UI through the table of `probe`, and nothing outside names it.
//! T1 serves `DOM` / `Overlay` commands from the runtime pump, also while paused
//! at a breakpoint. A scene only marks the immutable `DomSnapshot` as old; the
//! next command, expanded document or element picker that needs it builds it. Geometry
//! always comes from what T0 last presented (`PresentedSab` rows on T1, the
//! render nodes on T0), so highlight and picking follow scrolling and animation
//! while T1 is stopped. T0 reports picks itself through the connection `Sink`.
use crate::ui::extras::InlineItem;
use crate::ui::style::StyleProps;
use crate::ui::tree::{K_TEXT, IDX_MASK};
use crate::ui::hit_test::{self, HitTree};
use crate::{bindings::compositor::Session, compositor::Comp, probe::{DocumentProbe, Probes, Scene, SessionProbe, Source}};
use lith_inspector::{value,Fields,Value};
use lith_inspector::dev::{self as ui, Event, Location, UiDomains};
type UiEvent = Event<'static>;
use lapis_host::session::WindowHostEndpoint;
use std::any::Any;
use std::cell::Cell;
use std::ptr::NonNull;
use std::rc::Rc;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;

mod css;
mod control;
pub(crate) mod cursor;
pub(crate) mod record;
pub(crate) mod resources;

/// `backendNodeId` of the synthetic document. Node handles stay below 2^53 - 1.
const DOCUMENT: u64 = (1 << 53) - 1;
const NAMES: [&str; 13] = [
    "", "view", "text", "button", "#text", "icon", "image", "input", "textarea", "break", "path", "svg", "shape",
];


pub(crate) struct DomNode {
    flags: u32,
    inline_clipped: bool,
    kind: u32,
    semantic: Option<(String, String)>,
    children: Vec<u64>,
    text: Option<String>,
    source: Option<Location>,
    /// The node's own inline values and its resolved style (CSS domain).
    inline: Vec<InlineItem>,
    style: Option<Box<StyleProps>>,
    /// The `lith-class-*` rule its class literal names.
    rule: Option<Arc<css::Rule>>,
}

/// One committed tree. `epoch` changes with every new compositor.
pub(crate) struct DomSnapshot {
    epoch: u64,
    root: u64,
    nodes: HashMap<u64, DomNode>,
    links: HashMap<u32, (u64, u32)>,
}

impl DomSnapshot {
    fn parents(&self) -> HashMap<u64, u64> {
        let mut parents = HashMap::new();
        for (&h, n) in &self.nodes {
            for &c in &n.children {
                parents.insert(c, h);
            }
        }
        if self.root != 0 {
            parents.insert(self.root, DOCUMENT);
        }
        parents
    }
    fn children(&self, h: u64) -> &[u64] {
        if h == DOCUMENT {
            return if self.root == 0 { &[] } else { std::slice::from_ref(&self.root) };
        }
        self.nodes.get(&h).map_or(&[], |n| &n.children)
    }
    fn new(epoch: u64, root: u64, nodes: HashMap<u64, DomNode>) -> Self {
        let mut links = HashMap::new();
        for (&h, node) in &nodes {
            links.entry(slot(h)).or_insert((h, 0));
            let mut next = 0;
            for &child in node.children.iter().rev() {
                links.insert(slot(child), (child, next));
                next = slot(child);
            }
        }
        Self { epoch, root, nodes, links }
    }

    fn pick(&self, rect: &dyn Fn(u64) -> Option<[f64; 4]>, x: f64, y: f64) -> Option<u64> {
        let result = hit_test::hit_test(&Presented(self, rect), slot(self.root), x, y);
        self.links.get(&result).map(|link| link.0)
    }
}

fn slot(h: u64) -> u32 { h as u32 & IDX_MASK }

/// Presented origins already include scroll, anchors and transforms. The
/// snapshot has no paragraph fragments, so only box picking is available.
struct Presented<'a>(&'a DomSnapshot, &'a dyn Fn(u64) -> Option<[f64; 4]>);
impl HitTree for Presented<'_> {
    fn node(&self, id: u32) -> hit_test::Node {
        let h = self.0.links[&id].0;
        let n = &self.0.nodes[&h];
        let mut hit = hit_test::Node::styled(n.style.as_deref().unwrap_or(&StyleProps::default()), n.flags, n.kind == K_TEXT, n.inline_clipped);
        hit.rect = (self.1)(h).unwrap_or_default();
        // A presented child may be outside the logical box even without absolute positioning.
        hit.absolute_subtree = true;
        hit
    }
    fn first_child(&self, id: u32) -> u32 {
        self.0.children(self.0.links[&id].0).first().copied().map_or(0, slot)
    }
    fn next_sibling(&self, id: u32) -> u32 { self.0.links[&id].1 }
    fn parent(&self, _: u32) -> u32 { 0 }
    fn scroll(&self, _: u32) -> [f64; 2] { [0.; 2] }
    fn anchor_position(&self, id: u32) -> Option<[f64; 2]> {
        (self.1)(self.0.links[&id].0).map(|[x, y, ..]| [x, y])
    }
}

/// Only the generated `main` of a program built for inspection names it (the row `debugger` of the manifest).
#[allow(unsafe_code)] // for no_mangle: the name is unique
#[no_mangle]
pub extern "C" fn lith_debug_lapis() {
    crate::probe::register(&PROBES);
}
lith_macros::manifest!(r#"{"k":"debugger","symbol":"lith_debug_lapis"}"#);

pub(crate) static PROBES: Probes = Probes { session: || Arc::new(Shared::default()), document: || Box::new(Inspect::default()) };

/// T1 ⇄ T0. Highlight and inspect mode are atomics; T0 only reads them.
#[derive(Default)]
pub(crate) struct Shared {
    /// A client of the UI domains is there. Without one a frame reads this, and `repaint`, and nothing else.
    attached: AtomicBool,
    /// How many atlas pages the last picture filled, coverage and color.
    pages: [AtomicU32; 2],
    control: control::Control,
    /// The numbers the flight recorder polls (motion, scene commit, slowest frame).
    pub(crate) record: record::Record,
    highlight: AtomicU64,
    /// The client whose highlight is on screen: it leaves with the client.
    highlighter: Mutex<Option<String>>,
    /// The highlight changed, or a client came: a window at rest draws one more frame.
    repaint: AtomicBool,
    content: AtomicU32,
    border: AtomicU32,
    picking: AtomicBool,
    picker: Mutex<Option<String>>,
    picks: Mutex<Vec<(f64, f64)>>,
    sink: Mutex<Option<Arc<dyn ui::EventSink>>>,
    /// The last tree somebody asked for; T0 reads it to pick.
    snapshot: Mutex<Option<Arc<DomSnapshot>>>,
    /// A scene was committed since `snapshot` was built. T1 only.
    stale: AtomicBool,
    /// Inspect-mode hover from `Input.dispatchMouseEvent` (headless presenters).
    hover: Mutex<Option<(f64, f64)>>,
    /// `CSS.setStyleTexts` writes, applied by T1 before its next layout: (handle, property, mode, value).
    overrides: Mutex<Vec<(u64, u32, u32, f64)>>,
    /// `CSS.setStyleTexts` on a class rule: its edited declarations, and per user the properties it wrote.
    rule_edits: Mutex<HashMap<String, Vec<(String, String)>>>,
    ruled: Mutex<HashMap<u64, Vec<u32>>>,
    /// A platform press picked: its release (and moves until then) are consumed too.
    swallow: AtomicBool,
    /// `Input.dispatchMouseEvent mouseWheel` (headless presenters): T0 scrolls like a platform wheel tick.
    wheels: Mutex<Vec<[f64; 4]>>,
    /// Real/virtual pointer arbitration, the `cursor-*` ordinal T1 last set, CDP mouse samples (non-pick mode) and the drag being played.
    arbiter: Mutex<cursor::Arbiter>,
    cursor_kind: AtomicU32,
    injected: Mutex<Vec<(u32, f64, f64)>>,
    drag: Mutex<Option<cursor::Drag>>,
    wake: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl SessionProbe for Shared {
    /// Injected wheel ticks and pointer samples play here like those of the platform, also while T1 is paused or the window is covered.
    fn frame(&self, comp: &mut Comp) -> bool {
        if !self.watched() { return false; }
        self.record.set_motion(comp.in_motion());
        for [x, y, dx, dy] in self.take_wheels() {
            comp.play_wheel(x, y, dx, dy);
        }
        // CDP mouse events and a drag play as platform pointer samples (the gesture track here, PointerEvents on T1).
        let (samples, drag_done) = self.take_samples(comp.now);
        for (phase, x, y, time) in samples {
            self.inject(phase, x, y);
            comp.play_pointer(phase, x, y, time);
        }
        if drag_done {
            self.drag_done();
        }
        self.has_pending_work()
    }
    /// A screenshot, or a click or a key that waits to be shown: a window that is not seen draws the frame off screen for it.
    fn wants_pixels(&self, visible: bool) -> bool {
        self.watched() && (self.capture_pending() || !visible && self.present_pending())
    }
    /// Highlight and picks against the nodes of this picture.
    fn drawn(&self, comp: &mut Comp, windowed: bool) {
        // A heap snapshot asks for these later, also for a client that never looked at the UI
        let (mono, color) = comp.full_pages();
        self.pages[0].store(mono as u32, Ordering::Relaxed);
        self.pages[1].store(color as u32, Ordering::Relaxed);
        if !self.watched() { return; }
        // Inspect mode follows the window's pointer (points) like Chrome's hover highlight.
        let pointer = windowed.then_some(comp.pointer());
        let mut marks = Vec::new();
        self.render(&|h| comp.drawn_rect(h), pointer, &mut |rect, content, border| marks.push((rect, content, border)));
        for (rect, content, border) in marks { comp.draw_over(rect, content, border); }
    }
    fn presented(&self, comp: &mut Comp, pixels: bool) {
        if self.watched() { self.presented(comp.applied_seq, comp.scale, pixels, &mut comp.backend); }
    }
    fn frame_time(&self, us: f64) {
        if self.watched() { self.record.frame_time(us); }
    }
    fn pointer(&self, phase: u32, x: f64, y: f64) -> bool { self.consume(phase, x, y) }
    fn key(&self, kind: u32, id: u64, flags: u32) {
        if self.attached.load(Ordering::Relaxed) { self.record.push_key(kind, id, flags); }
    }
}

impl Shared {
    /// Somebody looks, or has just gone and left something to draw away.
    fn watched(&self) -> bool { self.attached.load(Ordering::Acquire) || self.repaint.load(Ordering::Acquire) }
    /// The first client: what T0 and T1 left out without one is made up for in the frame that this asks for. Until then something
    /// may be in motion, and an old tree is old.
    fn attach(&self) {
        if self.attached.load(Ordering::Acquire) { return; }
        self.record.set_motion(true);
        self.stale.store(true, Ordering::Release);
        self.attached.store(true, Ordering::Release);
        self.repaint.store(true, Ordering::Release);
        self.wake();
    }
    pub(crate) fn set_wake(&self, f: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.wake.lock() = f;
    }
    pub(crate) fn wake(&self) {
        if let Some(f) = self.wake.lock().clone() {
            f();
        }
    }
    pub(crate) fn has_pending_work(&self) -> bool {
        self.control.has_pending()
            || self.repaint.load(Ordering::Acquire)
            || !self.injected.lock().is_empty()
            || !self.wheels.lock().is_empty()
            || self.drag.lock().is_some()
            || !self.picks.lock().is_empty()
    }
    fn set_highlight(&self, owner: Option<&str>, h: u64) {
        *self.highlighter.lock() = owner.map(str::to_owned);
        self.highlight.store(h, Ordering::Release);
        self.repaint.store(true, Ordering::Release);
        self.wake();
    }
    /// `owner` closed its overlay or left: its inspect mode and its highlight end.
    fn release_overlay(&self, owner: &str) {
        let mut picker = self.picker.lock();
        if picker.as_deref() == Some(owner) {
            *picker = None;
            self.picking.store(false, Ordering::Release);
        }
        drop(picker);
        let held = self.highlighter.lock().as_deref() == Some(owner);
        if held {
            self.set_highlight(None, 0);
        }
    }
    fn snapshot(&self) -> Option<Arc<DomSnapshot>> {
        self.snapshot.lock().clone()
    }
    /// T0, a platform pointer sample in a window. In inspect mode a press picks the
    /// node under it and is not delivered to the app, nor is its release (Chrome's
    /// InspectTool swallows the mouse-up too); moves only hover.
    pub(crate) fn consume(&self, phase: u32, x: f64, y: f64) -> bool {
        use crate::wire::PointerPhase;
        self.arbiter.lock().real(phase, x, y);
        if self.attached.load(Ordering::Relaxed) { self.record.push_real(phase, x, y); }
        // A full click may be drained before render resolves its queued pick.
        if phase == PointerPhase::Up || phase == PointerPhase::Cancel {
            return self.swallow.swap(false, Ordering::AcqRel);
        }
        if self.picking.load(Ordering::Acquire) {
            if phase == PointerPhase::Down {
                self.picks.lock().push((x, y));
                self.swallow.store(true, Ordering::Release);
            }
            return true;
        }
        self.swallow.load(Ordering::Acquire)
    }
    /// T1, `setCursor`: the `cursor-*` ordinal of the node under the pointer.
    pub(crate) fn set_cursor_kind(&self, kind: u32) {
        self.cursor_kind.store(kind, Ordering::Relaxed);
    }
    /// The cursor as clients and screenshots see it now.
    pub(crate) fn cursor(&self) -> cursor::CursorState {
        self.arbiter.lock().state(cursor::Shape::of_kind(self.cursor_kind.load(Ordering::Relaxed)))
    }
    /// T0, before drawing the overlay: pointer samples to play now as (phase, x, y, time). Injected CDP mouse events first,
    /// then the due part of a drag; the second value says a drag just finished (the caller applies the samples, then calls `drag_done`).
    pub(crate) fn take_samples(&self, now: f64) -> (Vec<(u32, f64, f64, f64)>, bool) {
        let mut out: Vec<_> = std::mem::take(&mut *self.injected.lock()).into_iter().map(|(p, x, y)| (p, x, y, now)).collect();
        let mut done = false;
        let mut plan = self.drag.lock();
        if let Some(drag) = plan.as_mut() {
            let (due, finished) = drag.due(now);
            out.extend(due.into_iter().map(|(s, at)| (s.phase, s.x, s.y, at)));
            if finished {
                *plan = None;
                done = true;
            }
        }
        (out, done)
    }
    /// T0, after the samples were applied: the virtual pointer moved there.
    pub(crate) fn inject(&self, phase: u32, x: f64, y: f64) {
        self.arbiter.lock().inject(phase, x, y);
    }
    /// T0 played the whole drag: T1 now has to drain its events, commit and T0 present.
    pub(crate) fn drag_done(&self) {
        self.control.drag_done();
    }
    /// T0, before drawing the overlay: injected wheel ticks (x, y, dx, dy in points).
    pub(crate) fn take_wheels(&self) -> Vec<[f64; 4]> {
        std::mem::take(&mut *self.wheels.lock())
    }
    /// T0, once per frame after the scene is drawn: the highlighted handle and
    /// pending picks, resolved against the rows this frame presents.
    pub(crate) fn render(&self, rect: &dyn Fn(u64) -> Option<[f64; 4]>, pointer: Option<(f64, f64)>, draw: &mut dyn FnMut([f64; 4], u32, u32)) {
        self.repaint.store(false, Ordering::Release);
        // Inspect mode highlights the node under the pointer (platform or injected), picked on T0.
        let hover = self.hover.lock().take().or(pointer);
        if let Some((x, y)) = hover.filter(|_| self.picking.load(Ordering::Acquire)) {
            if let Some(hit) = self.snapshot().and_then(|s| s.pick(rect, x, y)) {
                self.highlight.store(hit, Ordering::Release);
            }
        }
        let h = self.highlight.load(Ordering::Acquire);
        if h != 0 {
            if let Some(r) = rect(h) {
                draw(r, self.content.load(Ordering::Relaxed), self.border.load(Ordering::Relaxed));
            }
        }
        let picks = std::mem::take(&mut *self.picks.lock());
        if picks.is_empty() || !self.picking.load(Ordering::Acquire) {
            return;
        }
        let Some(snapshot) = self.snapshot() else { return };
        let owner = self.picker.lock().clone();
        let sink = self.sink.lock().clone();
        for (x, y) in picks {
            let Some(hit) = snapshot.pick(rect, x, y) else { continue };
            self.highlight.store(hit, Ordering::Release);
            // One pick leaves inspect mode, as Chrome's element picker does. The client
            // then pushes the node (`DOM.pushNodesByBackendIdsToFrontend` → `DOM.setChildNodes`).
            *self.picker.lock() = None;
            self.picking.store(false, Ordering::Release);
            if let Some(sink) = &sink {
                let _ = sink.send(Event::new(owner.as_deref(), "Overlay.inspectNodeRequested", value!({"backendNodeId":hit})));
            }
            break;
        }
    }
}

/// Set by every scene, cleared when the compositor goes. The compositor and the provider share it, both on T1.
type SourceCell = Rc<Cell<Option<NonNull<dyn Source>>>>;

/// What this unit put into the slot of the session.
fn shared_of(host: &WindowHostEndpoint) -> Arc<Shared> {
    let probe: Arc<dyn Any + Send + Sync> = host.ui::<crate::a11y::SessionUi>().probe.0.clone().expect("a session of a program with a debugger");
    probe.downcast().expect("one debugger in a program")
}

/// T1 side kept on the compositor. Registers its provider on first use, on T1.
#[derive(Default)]
pub(crate) struct Inspect(Option<Live>);
impl Inspect {
    fn live(&mut self, host: &Arc<WindowHostEndpoint>) -> &mut Live {
        self.0.get_or_insert_with(|| {
            let _scope = lapis_host::session::enter(host.clone());
            Live::new(shared_of(host), host.clone())
        })
    }
    /// Something to do only for a client.
    fn watched(&self) -> Option<&Live> { self.0.as_ref().filter(|live| live.shared.attached.load(Ordering::Relaxed)) }
}
impl DocumentProbe for Inspect {
    /// Before there is a client: one asks later where a node comes from, and nothing else knows it then.
    fn created(&mut self, host: &Arc<WindowHostEndpoint>, handle: i64) { self.live(host).created(handle); }
    fn styled(&mut self, host: &Arc<WindowHostEndpoint>, handle: i64) { self.live(host).styled(handle); }
    fn cursor(&self, kind: u32) {
        if let Some(live) = &self.0 { live.shared.set_cursor_kind(kind); }
    }
    fn input(&self, events: &mut crate::segments::EventSeg) { self.drain_input(events); }
    fn committed(&self, seq: u64) { self.commit_shown(seq); }
    /// The `CSS.setStyleTexts` writes queued since the last layout.
    fn before_layout(&self, ui: &mut crate::ui::tree::Ui) {
        let Some(live) = self.watched() else { return };
        let writes = std::mem::take(&mut *live.shared.overrides.lock());
        for (h, prop, mode, v) in writes {
            let h = h as i64;
            if ui.valid(h) && ui.kind(h) != K_TEXT && crate::ui::environment::valid_style(prop, mode, v) {
                ui.set_style_value(h, prop, mode, v);
            }
        }
    }
    fn scene(&mut self, host: &Arc<WindowHostEndpoint>, ui: &crate::ui::tree::Ui, source: NonNull<dyn Source>) {
        self.live(host).publish(ui, source);
    }
}

struct Live {
    shared: Arc<Shared>,
    source: SourceCell,
    epoch: u64,
    /// Drop the records of retired nodes when there are this many.
    prune_at: usize,
    sources: HashMap<u64, Location>,
    /// Explicit class sites by node and cached source anchors.
    classes: HashMap<u64, Arc<css::Site>>,
    sites: HashMap<(String, u32, u32), Option<Arc<css::Site>>>,
}

impl Live {
    fn new(shared: Arc<Shared>, host: Arc<lapis_host::session::WindowHostEndpoint>) -> Self {
        let epoch = host.id;
        #[cfg(feature = "os-tester")]
        host.ui::<crate::a11y::SessionUi>().telemetry.init(epoch);
        // Weak: the session has what is shared, and that would have the session.
        let session = Arc::downgrade(&host);
        shared.set_wake(Some(Arc::new(move || if let Some(host) = session.upgrade() { host.wake(); })));
        let source = SourceCell::default();
        ui::register(Box::new(Provider::new(shared.clone(), source.clone(), host)));
        Self { shared, source, epoch, prune_at: 1024, sources: HashMap::new(), classes: HashMap::new(), sites: HashMap::new() }
    }
    /// A managed call created `handle`: remember the innermost `.tsx` frame.
    fn created(&mut self, handle: i64) {
        if let Some(location) = ui::locate() {
            self.sources.insert(handle as u64, location);
        }
    }
    /// The innermost JSX frame points to the class closure.
    fn styled(&mut self, handle: i64) {
        let Some(l) = ui::locate() else { return };
        let key = (l.script_id.clone(), l.line, l.column);
        let site = self.sites.entry(key).or_insert_with(|| css::Site::read(&ui::source_line(&l)?, l).map(Arc::new)).clone();
        match site {
            Some(site) => self.classes.insert(handle as u64, site),
            None => self.classes.remove(&(handle as u64)),
        };
    }
    /// A new scene. Nothing here may depend on the size of the tree.
    fn publish(&mut self, ui: &crate::ui::tree::Ui, source: NonNull<dyn Source>) {
        // The first tree, or a new compositor's instead of the one clients expanded. DevTools asks for it at once, and only once.
        let first = self.source.replace(Some(source)).is_none();
        if self.shared.attached.load(Ordering::Relaxed) {
            self.shared.stale.store(true, Ordering::Release);
            // The element picker works on T0 with the old tree until T1 has the new one. Nobody else keeps it.
            if !self.shared.picking.load(Ordering::Acquire) {
                *self.shared.snapshot.lock() = None;
            }
        }
        if self.sources.len().max(self.classes.len()) >= self.prune_at {
            self.sources.retain(|&h, _| ui.valid(h as i64));
            self.classes.retain(|&h, _| ui.valid(h as i64));
            self.prune_at = (self.sources.len().max(self.classes.len()) * 2).max(1024);
        }
        if first {
            if let Some(sink) = ui::sink() {
                let _ = sink.send(Event::new(None, "DOM.documentUpdated", value!({})));
            }
        }
    }
    fn snapshot(&self, &Scene { ui, root, semantics, .. }: &Scene<'_>) -> DomSnapshot {
        let mut rules: HashMap<(*const css::Site, u16), Arc<css::Rule>> = HashMap::new();
        let mut nodes = HashMap::new();
        let mut stack = if ui.valid(root) { vec![root] } else { Vec::new() };
        while let Some(h) = stack.pop() {
            let mut children = Vec::new();
            let mut c = ui.first_child(h);
            while c != 0 {
                children.push(c as u64);
                stack.push(c);
                c = ui.next_sibling(c);
            }
            let kind = ui.kind(h);
            let text = (kind == K_TEXT).then(|| String::from_utf16_lossy(ui.text(h)));
            let (inline, style) = if kind == K_TEXT { (Vec::new(), None) } else { (ui.inline_items(h), Some(Box::new(ui.style(h).clone()))) };
            let rule = self.classes.get(&(h as u64)).zip(ui.class_style(h)).map(|(site, (id, base))| {
                rules.entry((Arc::as_ptr(site), id)).or_insert_with(|| Arc::new(css::Rule::new(site.resolved(id), base))).clone()
            });
            let semantic = semantics.and_then(|s| s.record(h)).map(|r| {
                let role = match r.role {
                    accesskit::Role::ScrollView => "scroll".to_owned(),
                    role if crate::ui::semantics::is_text_entry(role) => NAMES.get(kind as usize).unwrap_or(&"input").to_string(),
                    role => format!("{role:?}").to_ascii_lowercase(),
                };
                (role, r.name.clone())
            });
            nodes.insert(h as u64, DomNode { flags: ui.flags_of(ui.index(h)), inline_clipped: ui.inline_clipped(ui.index(h)), kind, semantic, children, text, source: self.sources.get(&(h as u64)).cloned(), inline, style, rule });
        }
        let root = if ui.valid(root) { root as u64 } else { 0 };
        DomSnapshot::new(self.epoch, root, nodes)
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.source.set(None);
    }
}

#[derive(Default)]
struct Client {
    epoch: u64,
    ids: HashMap<u64, i64>,
    handles: HashMap<i64, u64>,
    next: i64,
    /// Parents whose children this client holds, with the children it holds.
    expanded: HashMap<u64, Vec<u64>>,
    counts: HashMap<u64, usize>,
    texts: HashMap<u64, String>,
}

impl Client {
    fn id(&mut self, h: u64) -> i64 {
        if let Some(&id) = self.ids.get(&h) {
            return id;
        }
        self.next += 1;
        self.ids.insert(h, self.next);
        self.handles.insert(self.next, h);
        self.next
    }
    fn forget(&mut self, h: u64) {
        if let Some(children) = self.expanded.remove(&h) {
            for c in children {
                self.forget(c);
            }
        }
        self.counts.remove(&h);
        self.texts.remove(&h);
        if let Some(id) = self.ids.remove(&h) {
            self.handles.remove(&id);
        }
    }
    /// A CDP `Node`; `depth` levels of children are sent and recorded.
    fn node(&mut self, s: &DomSnapshot, h: u64, depth: i64) -> Value {
        let id = self.id(h);
        let children = s.children(h).to_vec();
        let mut node = if h == DOCUMENT {
            value!({"nodeId":id,"backendNodeId":h,"nodeType":9,"nodeName":"#document","localName":"","nodeValue":"",
                "documentURL":"lith://lapis","baseURL":"lith://lapis","xmlVersion":""})
        } else {
            let n = &s.nodes[&h];
            match &n.text {
                Some(text) => {
                    self.texts.insert(h, text.clone());
                    value!({"nodeId":id,"backendNodeId":h,"nodeType":3,"nodeName":"#text","localName":"","nodeValue":text})
                }
                None => {
                    let name = NAMES.get(n.kind as usize).copied().unwrap_or("element");
                    let mut attributes = Vec::new();
                    if let Some(l) = &n.source {
                        attributes.push(value!("lith-source"));
                        attributes.push(value!(format!("{}:{}:{}", l.url, l.line + 1, l.column + 1)));
                    }
                    value!({"nodeId":id,"backendNodeId":h,"nodeType":1,"nodeName":name.to_uppercase(),"localName":name,
                        "nodeValue":"","attributes":attributes})
                }
            }
        };
        if let Some((role, name)) = s.nodes.get(&h).and_then(|n| n.semantic.as_ref()) {
            *node.slot("role") = value!(role);
            *node.slot("name") = value!(name);
        }
        *node.slot("childNodeCount") = value!(children.len());
        if let Some(l) = s.nodes.get(&h).and_then(|n| n.source.as_ref()) {
            *node.slot("sourceLocation") = value!({"scriptId":l.script_id,"url":l.url,"lineNumber":l.line,"columnNumber":l.column});
        }
        if depth != 0 && !children.is_empty() {
            let list: Vec<Value> = children.iter().map(|&c| self.node(s, c, depth - 1)).collect();
            *node.slot("children") = Value::Array(list);
            self.expanded.insert(h, children);
        } else {
            self.counts.insert(h, children.len());
        }
        node
    }
    /// Expanded-subtree diff against the newest snapshot.
    fn sync(&mut self, owner: &str, s: &DomSnapshot, events: &mut Vec<UiEvent>) {
        let event = |method, params| Event::new(Some(owner), method, params);
        let parents: Vec<u64> = self.expanded.keys().copied().collect();
        // All that has left is reported first: a node that changes parents is then new to the one it goes to.
        let mut changed = Vec::new();
        for parent in parents {
            let Some(old) = self.expanded.get(&parent).cloned() else { continue };
            if parent != DOCUMENT && !s.nodes.contains_key(&parent) {
                continue; // Its own parent reports the removal.
            }
            let new = s.children(parent).to_vec();
            if old == new {
                continue;
            }
            let parent_id = self.ids[&parent];
            let kept: HashSet<u64> = new.iter().copied().collect();
            let stays: Vec<u64> = old.iter().copied().filter(|h| kept.contains(h)).collect();
            let order: Vec<u64> = new.iter().copied().filter(|h| stays.contains(h)).collect();
            // A reorder of surviving children is reported as remove + insert.
            let removed: Vec<u64> = if stays == order { old.iter().copied().filter(|h| !kept.contains(h)).collect() } else { old.clone() };
            for h in removed {
                if let Some(&id) = self.ids.get(&h) {
                    events.push(event("DOM.childNodeRemoved", value!({"parentNodeId":parent_id,"nodeId":id})));
                }
                self.forget(h);
            }
            changed.push((parent, parent_id, new));
        }
        for (parent, parent_id, new) in changed {
            let mut previous = 0;
            for &h in &new {
                if !self.ids.contains_key(&h) {
                    let node = self.node(s, h, 0);
                    events.push(event("DOM.childNodeInserted", value!({"parentNodeId":parent_id,"previousNodeId":previous,"node":node})));
                }
                previous = self.ids[&h];
            }
            self.expanded.insert(parent, new);
        }
        let counted: Vec<(u64, usize)> = self.counts.iter().map(|(&h, &n)| (h, n)).collect();
        for (h, n) in counted {
            let now = s.children(h).len();
            if now != n && self.ids.contains_key(&h) && (h == DOCUMENT || s.nodes.contains_key(&h)) {
                events.push(event("DOM.childNodeCountUpdated", value!({"nodeId":self.ids[&h],"childNodeCount":now})));
                self.counts.insert(h, now);
            }
        }
        let texts: Vec<u64> = self.texts.keys().copied().collect();
        for h in texts {
            if let Some(text) = s.nodes.get(&h).and_then(|n| n.text.as_ref()) {
                if self.texts.get(&h) != Some(text) {
                    events.push(event("DOM.characterDataModified", value!({"nodeId":self.ids[&h],"characterData":text})));
                    self.texts.insert(h, text.clone());
                }
            }
        }
    }
}

struct Provider {
    a11y: Arc<crate::a11y::Host>,
    host: Arc<lapis_host::session::WindowHostEndpoint>,
    shared: Arc<Shared>,
    source: SourceCell,
    /// Who expanded a document: they hear about every change of it.
    clients: HashMap<String, Client>,
    /// Rule sheets announced to each client.
    sheets: HashMap<String, HashSet<String>>,
    /// Who sent a command and has not left.
    owners: HashSet<String>,
    /// Who reads roles and names. The accessibility tree, which costs as much as the rest of a frame, is kept only for them.
    readers: HashSet<String>,
}

/// `$0` and console nodes: a RemoteObject naming the handle (the runtime keeps it in the inspected history).
const NODE_OBJECT: &str = "lith-node:";

fn node_object(s: &DomSnapshot, h: u64) -> Option<Value> {
    let n = s.nodes.get(&h)?;
    let name = if n.text.is_some() { "#text" } else { NAMES.get(n.kind as usize).copied().unwrap_or("element") };
    let class = if n.text.is_some() { "LapisText".to_string() } else { format!("Lapis-{name}") };
    Some(value!({"type":"object","subtype":"node","className":class,
        "description":name,"objectId":format!("{NODE_OBJECT}{h}")}))
}

/// The creation site as a V8 function location (Reveal in Sources) or a one-frame creation stack.
fn location_value(l: &Location) -> Value {
    value!({"scriptId":l.script_id,"lineNumber":l.line,"columnNumber":l.column})
}

impl Client {
    /// Sends the ancestors of `h` that the client has not expanded; 0 when `h` is not in the tree.
    fn push(&mut self, owner: &str, s: &DomSnapshot, parents: &HashMap<u64, u64>, h: u64, events: &mut Vec<UiEvent>) -> i64 {
        let mut chain = vec![h];
        while let Some(&up) = parents.get(chain.last().unwrap()) {
            chain.push(up);
        }
        if chain.last() != Some(&DOCUMENT) {
            return 0;
        }
        for &parent in chain.iter().skip(1).rev() {
            if !self.expanded.contains_key(&parent) {
                let id = self.id(parent);
                let nodes: Vec<Value> = s.children(parent).to_vec().iter().map(|&c| self.node(s, c, 0)).collect();
                self.expanded.insert(parent, s.children(parent).to_vec());
                events.push(Event::new(Some(owner), "DOM.setChildNodes", value!({"parentId":id,"nodes":nodes})));
            }
        }
        self.id(h)
    }
}

fn color(c: &ui::Value<'_>) -> u32 {
    let byte = |k: &str| c.field(k).as_f64().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
    let a = (c.field("a").as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 255.0).round() as u32;
    byte("r") << 24 | byte("g") << 16 | byte("b") << 8 | a
}

impl Drop for Provider {
    fn drop(&mut self) {
        if !self.readers.is_empty() { self.a11y.inspect(false); }
        self.shared.attached.store(false, Ordering::Release);
    }
}

impl Provider {
    /// In the session of `host`, whose accessibility it reads.
    fn new(shared: Arc<Shared>, source: SourceCell, host: Arc<lapis_host::session::WindowHostEndpoint>) -> Self {
        Self { a11y: crate::a11y::host(), host, shared, source, clients: HashMap::new(), sheets: HashMap::new(), owners: HashSet::new(), readers: HashSet::new() }
    }
    /// The tree comes with the next frame, so ask for one.
    fn read_roles(&mut self, owner: &str) {
        if self.readers.insert(owner.into()) && self.readers.len() == 1 {
            self.a11y.inspect(true);
            self.host.wake();
        }
    }
    fn leave_roles(&mut self, owner: &str) {
        if self.readers.remove(owner) && self.readers.is_empty() {
            self.a11y.inspect(false);
            self.host.wake();
        }
    }
    #[allow(unsafe_code)]
    fn scene(&self) -> Option<Scene<'_>> {
        // SAFETY: the compositor lives in its managed object, which does not move, and `Live::drop` clears the cell.
        // Commands and `sync` run on T1 from the runtime pump, between statements of the program: no method of the
        // compositor (and so no `&mut` to it) is on the stack.
        self.source.get().map(|source| unsafe { source.as_ref() }.scene())
    }
    /// The tree of the newest scene. While T1 is paused between two scenes, a tree built now is the one it is changing.
    fn snapshot(&self) -> Option<Arc<DomSnapshot>> {
        if self.shared.stale.swap(false, Ordering::AcqRel) {
            if let Some(scene) = self.scene() {
                let inspect = scene.probe.and_then(|probe| (probe as &dyn Any).downcast_ref::<Inspect>());
                let built = inspect.and_then(|i| i.0.as_ref()).map(|live| Arc::new(live.snapshot(&scene)));
                *self.shared.snapshot.lock() = built;
            }
        }
        self.shared.snapshot()
    }
    fn rect(&self) -> impl Fn(u64) -> Option<[f64; 4]> + '_ {
        let geometry = self.scene().and_then(|scene| Some(scene.session?.read_transport().ok()?.presented_rows()));
        move |h| {
            let (sab, max) = geometry.as_ref()?;
            let p = sab.node_row(h as u32, *max)?;
            (u64::from(p.reserved) == h >> 32).then(|| [f64::from(p.x), f64::from(p.y), f64::from(p.w), f64::from(p.h)])
        }
    }
    fn handle(&self, owner: &str, p: &ui::Value<'_>) -> Result<u64, String> {
        if let Some(h) = p.field("backendNodeId").as_u64() {
            return Ok(h);
        }
        let id = p.field("nodeId").as_i64().ok_or("Expected nodeId or backendNodeId")?;
        self.clients.get(owner).and_then(|c| c.handles.get(&id).copied()).ok_or_else(|| "No node with given id found".into())
    }
}

/// Why a UI-domain command failed: the RPC code tells a client whether to fix its params, retry later or stop asking (CR 2.2c).
enum Fail {
    Params(String),
    State(String),
    Unknown(String),
}
impl From<String> for Fail {
    fn from(message: String) -> Self { Fail::Params(message) }
}
impl From<&str> for Fail {
    fn from(message: &str) -> Self { Fail::Params(message.into()) }
}
impl From<Fail> for ui::RpcError {
    fn from(f: Fail) -> Self {
        match f {
            Fail::Params(m) => ui::RpcError::new(ui::ErrorCode::InvalidParams, m),
            Fail::State(m) => ui::RpcError::new(ui::ErrorCode::State, m),
            Fail::Unknown(m) => ui::RpcError::new(ui::ErrorCode::UnknownMethod, m),
        }
    }
}

impl Provider {
    fn command(&mut self, owner: &str, method: &str, p: &ui::Value<'_>, events: &mut Vec<UiEvent>) -> Result<Value, Fail> {
        *self.shared.sink.lock() = ui::sink();
        if self.owners.insert(owner.into()) { self.shared.attach(); }
        let once = p.field("once").as_bool() == Some(true);
        let roles = p.field("roles").as_bool() == Some(true);
        match method {
            "DOM.enable" => self.read_roles(owner),
            "DOM.getDocument" if roles || !once => self.read_roles(owner),
            "DOM.disable" => self.leave_roles(owner),
            _ => {}
        }
        let need = || self.snapshot().ok_or_else(|| Fail::State("No UI tree committed yet".into()));
        let expanded = || Fail::State("DOM.getDocument first".into());
        match method {
            "Lith.frameStatus" => {
                let (motion, seq, slow_us) = self.shared.record.status();
                return Ok(value!({"frame":self.shared.control.frame(),"cursor":self.shared.cursor().value(),"motion":motion,"seq":seq,"slowUs":slow_us,"real":self.shared.record.take_real(),"keys":self.shared.record.take_keys()}));
            }
            "Lith.interact" => {
                let res = self.interact(need()?.as_ref(), p);
                self.shared.wake();
                return Ok(res?);
            }
            "Page.captureScreenshot" => return Ok(self.screenshot(p)?),
            "DOM.enable" | "Overlay.enable" | "CSS.enable" => {}
            // Enabled again, the client gets the rule sheets announced again.
            "CSS.disable" => {
                self.sheets.remove(owner);
            }
            "Overlay.disable" => self.shared.release_overlay(owner),
            "DOM.disable" => {
                self.clients.remove(owner);
                self.sheets.remove(owner);
            }
            "DOM.getDocument" => {
                let s = need()?;
                // The caller cannot go on without roles, and asks again until there are some.
                if roles && !s.nodes.is_empty() && s.nodes.values().all(|n| n.semantic.is_none()) {
                    self.shared.stale.store(true, Ordering::Release);
                    return Ok(value!({"rolesPending":true}));
                }
                let mut client = Client { epoch: s.epoch, ..Client::default() };
                let depth = p.field("depth").as_i64().unwrap_or(1);
                let root = client.node(&s, DOCUMENT, depth);
                // `once`: one look by backend ids. Such a caller has no document to keep up to date.
                if !once {
                    self.clients.insert(owner.into(), client);
                }
                return Ok(value!({"root":root}));
            }
            "DOM.requestChildNodes" => {
                let s = need()?;
                let h = self.handle(owner, p)?;
                if h != DOCUMENT && !s.nodes.contains_key(&h) {
                    return Err("No node with given id found".into());
                }
                let client = self.clients.get_mut(owner).ok_or_else(expanded)?;
                let depth = p.field("depth").as_i64().unwrap_or(1);
                let parent = client.id(h);
                let nodes: Vec<Value> = s.children(h).to_vec().iter().map(|&c| client.node(&s, c, depth - 1)).collect();
                client.expanded.insert(h, s.children(h).to_vec());
                events.push(Event::new(Some(owner), "DOM.setChildNodes", value!({"parentId":parent,"nodes":nodes})));
            }
            "DOM.pushNodesByBackendIdsToFrontend" => {
                let s = need()?;
                let parents = s.parents();
                let client = self.clients.get_mut(owner).ok_or_else(expanded)?;
                let mut ids = Vec::new();
                for h in p.field("backendNodeIds").as_array().ok_or("Expected backendNodeIds")?.iter().filter_map(Fields::as_u64) {
                    ids.push(client.push(owner, &s, &parents, h, events));
                }
                return Ok(value!({"nodeIds":ids}));
            }
            "DOM.requestNode" => {
                let s = need()?;
                let h = p.field("objectId").as_str().and_then(|id| id.strip_prefix(NODE_OBJECT)).and_then(|h| h.parse().ok())
                    .ok_or("Not a Lapis node object")?;
                let parents = s.parents();
                let client = self.clients.get_mut(owner).ok_or_else(expanded)?;
                return match client.push(owner, &s, &parents, h, events) {
                    0 => Err(Fail::State("Node is not in the document".into())),
                    id => Ok(value!({"nodeId":id})),
                };
            }
            // The runtime adds `object` to the `$0` history (HeapProfiler.addInspectedHeapObject's list).
            "DOM.resolveNode" | "DOM.setInspectedNode" => {
                let s = need()?;
                let h = self.handle(owner, p)?;
                return Ok(value!({"object":node_object(&s, h).ok_or("No node with given id found")?}));
            }
            "DOM.setNodeStackTracesEnabled" => {}
            "DOM.getNodeStackTraces" => {
                let s = need()?;
                let h = self.handle(owner, p)?;
                let Some(l) = s.nodes.get(&h).and_then(|n| n.source.as_ref()) else { return Ok(value!({})) };
                let mut frame = location_value(l);
                *frame.slot("url") = value!(l.url);
                *frame.slot("functionName") = value!("");
                return Ok(value!({"creation":{"callFrames":[frame]}}));
            }
            // Runtime.getProperties of a node object (routed by the runtime): its creation site.
            "Lith.nodeProperties" => {
                let s = need()?;
                let h = p.field("objectId").as_str().and_then(|id| id.strip_prefix(NODE_OBJECT)).and_then(|h| h.parse::<u64>().ok())
                    .ok_or("Not a Lapis node object")?;
                let n = s.nodes.get(&h).ok_or_else(|| Fail::State("Node retired".into()))?;
                let name = node_object(&s, h).map(|o| o.field("description").clone()).unwrap_or(Value::Null);
                let property = |k: &str, v: Value| value!({"name":k,"value":v,"isOwn":true,"enumerable":true,"configurable":false,"writable":false});
                let mut result = vec![property("backendNodeId", value!({"type":"number","value":h})), property("localName", value!({"type":"string","value":name}))];
                if let Some(text) = &n.text {
                    result.push(property("nodeValue", value!({"type":"string","value":text})));
                }
                let internal: Vec<Value> = n.source.iter().map(|l| value!({"name":"[[FunctionLocation]]",
                    "value":{"type":"object","subtype":"internal#location","value":location_value(l),"description":"Object"}})).collect();
                return Ok(value!({"result":result,"internalProperties":internal}));
            }
            m if m.starts_with("CSS.") => {
                let s = need()?;
                let handle = self.handle(owner, p);
                // A rule's sheet is announced (CSS.styleSheetAdded) before the first reply naming it.
                if let Some(rule) = handle.as_ref().ok().and_then(|h| s.nodes.get(h)).and_then(|n| n.rule.as_ref()) {
                    if self.sheets.entry(owner.into()).or_default().insert(rule.site.id.clone()) {
                        events.push(Event::new(Some(owner), "CSS.styleSheetAdded", value!({"header":rule.site.header()})));
                    }
                }
                return Ok(css::command(&self.shared, &s, handle, m, p)?);
            }
            "DOM.describeNode" => {
                let s = need()?;
                let h = self.handle(owner, p)?;
                if h != DOCUMENT && !s.nodes.contains_key(&h) {
                    return Err("No node with given id found".into());
                }
                let mut scratch = Client::default();
                let mut node = scratch.node(&s, h, p.field("depth").as_i64().unwrap_or(0));
                *node.slot("nodeId") = value!(self.clients.get(owner).and_then(|c| c.ids.get(&h)).copied().unwrap_or(0));
                return Ok(value!({"node":node}));
            }
            "DOM.getBoxModel" => {
                let h = self.handle(owner, p)?;
                let [x, y, w, h1] = self.rect()(h).ok_or("Could not compute box model.")?;
                let quad = value!([x, y, x + w, y, x + w, y + h1, x, y + h1]);
                return Ok(value!({"model":{"content":quad,"padding":quad,"border":quad,"margin":quad,"width":w,"height":h1}}));
            }
            "DOM.getNodeForLocation" => {
                let s = need()?;
                let (x, y) = (p.field("x").as_f64().ok_or("Expected x")?, p.field("y").as_f64().ok_or("Expected y")?);
                let hit = s.pick(&self.rect(), x, y).ok_or("No node found at given location")?;
                let id = self.clients.get(owner).and_then(|c| c.ids.get(&hit)).copied().unwrap_or(0);
                return Ok(value!({"backendNodeId":hit,"frameId":"root","nodeId":id}));
            }
            "Overlay.highlightNode" => {
                let h = self.handle(owner, p)?;
                let config = p.field("highlightConfig");
                self.shared.content.store(color(config.field("contentColor")), Ordering::Relaxed);
                self.shared.border.store(color(config.field("borderColor")), Ordering::Relaxed);
                self.shared.set_highlight(Some(owner), h);
            }
            "Overlay.hideHighlight" => self.shared.set_highlight(None, 0),
            "Overlay.setInspectMode" => {
                let on = p.field("mode").as_str().ok_or("Expected mode")? != "none";
                if on {
                    let config = p.field("highlightConfig");
                    self.shared.content.store(color(config.field("contentColor")), Ordering::Relaxed);
                    self.shared.border.store(color(config.field("borderColor")), Ordering::Relaxed);
                    // What the pointer passes over from now on is this client's highlight.
                    *self.shared.highlighter.lock() = Some(owner.into());
                }
                *self.shared.picker.lock() = on.then(|| owner.to_string());
                self.shared.picking.store(on, Ordering::Release);
                if on {
                    self.snapshot(); // T0 picks in it, also while T1 is paused.
                }
            }
            // Headless presenters: the pointer goes to T0 like a platform press.
            "Input.dispatchMouseEvent" => {
                // A wheel tick scrolls on T0 like a platform one (also while T1 is paused).
                if p.field("type").as_str() == Some("mouseWheel") {
                    let f = |k: &str| p.field(k).as_f64().ok_or_else(|| format!("Expected {k}"));
                    self.shared.wheels.lock().push([f("x")?, f("y")?, p.field("deltaX").as_f64().unwrap_or(0.0), p.field("deltaY").as_f64().unwrap_or(0.0)]);
                    self.shared.wake();
                    return Ok(value!({}));
                }
                let kind = p.field("type").as_str();
                if !matches!(kind, Some("mousePressed" | "mouseMoved" | "mouseReleased")) {
                    return Ok(value!({}));
                }
                let (x, y) = (p.field("x").as_f64().ok_or("Expected x")?, p.field("y").as_f64().ok_or("Expected y")?);
                // Inspect mode picks; otherwise the sample joins the normal input queue (T0 plays it like a platform pointer).
                if self.shared.picking.load(Ordering::Acquire) {
                    match kind {
                        Some("mouseMoved") => *self.shared.hover.lock() = Some((x, y)),
                        Some("mousePressed") => self.shared.picks.lock().push((x, y)),
                        _ => {}
                    }
                } else {
                    if !matches!(p.field("button").as_str(), None | Some("none" | "left")) {
                        return Ok(value!({}));
                    }
                    let phase = match kind {
                        Some("mousePressed") => crate::wire::PointerPhase::Down,
                        Some("mouseReleased") => crate::wire::PointerPhase::Up,
                        _ => crate::wire::PointerPhase::Move,
                    };
                    self.shared.injected.lock().push((phase, x, y));
                    self.shared.wake();
                }
            }
            _ => return Err(Fail::Unknown(format!("{method} is not implemented in this slice"))),
        }
        Ok(value!({}))
    }
}

#[cfg(feature = "os-tester")]
mod os_tester;

impl UiDomains for Provider {
    fn command(&mut self, c: &ui::Command<'_>, events: &mut Vec<UiEvent>) -> ui::Reply {
        if matches!(c.method, "Lith.osWindow" | "Lith.osTelemetry" | "Lith.osMeasure" | "Lith.osOcclusion") {
            #[cfg(feature = "os-tester")]
            return os_tester::command(&self.host.ui::<crate::a11y::SessionUi>().telemetry, c)
                .map_err(|e| ui::RpcError::new(ui::ErrorCode::InvalidParams, e));
            #[cfg(not(feature = "os-tester"))]
            return Err(ui::RpcError::new(ui::ErrorCode::Unavailable, "os-tester feature not enabled"));
        }
        self.command(c.owner, c.method, &c.params, events).map_err(ui::RpcError::from)
    }
    fn sync(&mut self, events: &mut Vec<UiEvent>) {
        if self.clients.is_empty() && !self.shared.picking.load(Ordering::Acquire) {
            return;
        }
        let Some(s) = self.snapshot() else { return };
        css::reapply(&self.shared, &s);
        for (owner, client) in &mut self.clients {
            if client.epoch == s.epoch {
                client.sync(owner, &s, events);
            }
        }
    }

    fn disconnect(&mut self, owner: &str) {
        self.clients.remove(owner);
        self.sheets.remove(owner);
        self.leave_roles(owner);
        self.shared.release_overlay(owner);
        self.owners.remove(owner);
        if self.owners.is_empty() { self.shared.attached.store(false, Ordering::Release); }
    }
}

#[cfg(test)]
#[allow(unsafe_code)]
mod tests {
    use super::*;

    /// A node that moves to another expanded parent is reported gone from one and put into the other, whichever is looked at first.
    #[test]
    fn a_node_that_changes_parents_is_reported_to_both() {
        let before = snapshot(1, &[(1, &[2, 3]), (2, &[4]), (3, &[5]), (4, &[]), (5, &[])]);
        let after = snapshot(1, &[(1, &[2, 3]), (2, &[5]), (3, &[4]), (4, &[]), (5, &[])]);
        let mut client = Client::default();
        client.node(&before, DOCUMENT, -1);
        let mut events = Vec::new();
        client.sync("a", &after, &mut events);
        let count = |method: &str| events.iter().filter(|e| format!("{e:?}").contains(method)).count();
        assert_eq!((count("DOM.childNodeRemoved"), count("DOM.childNodeInserted")), (2, 2), "{events:?}");
        assert!(client.ids.contains_key(&4) && client.ids.contains_key(&5));
    }

    /// Turned off and on again, the domain announces the rule sheets again.
    #[test]
    fn disabling_the_domains_forgets_the_announced_sheets() {
        for method in ["CSS.disable", "DOM.disable"] {
            let mut p = provider(snapshot(1, &[(1, &[])]));
            p.sheets.entry("a".into()).or_default().insert("lith-class-1-0-0".into());
            let command = ui::Command { id: 1, owner: "a", method, params: lith_inspector::value!({}) };
            assert!(UiDomains::command(&mut p, &command, &mut Vec::new()).is_ok());
            assert!(!p.sheets.contains_key("a"), "{method}");
        }
    }

    /// CR 2.2c: the RPC code says why a command failed (not every failure is -32602 InvalidParams).
    #[test]
    fn a_frame_does_nothing_for_the_debugger_until_a_client_is_there() {
        super::lith_debug_lapis();
        let host: Arc<WindowHostEndpoint> = Default::default();
        let _scope = lapis_host::session::enter(host.clone());
        let t = crate::transport::Transport::new(crate::transport::Config { width: 8, height: 8, ..Default::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(8, 8)));
        let shared = shared_of(&host);
        let play = |comp: &mut Comp| {
            shared.key(lapis_host::IN_KEYDOWN, 1, 0);
            shared.wheels.lock().push([1., 1., 0., 1.]);
            comp.frame(16.);
            (shared.record.take_keys() != value!([]), shared.take_wheels().is_empty())
        };
        assert_eq!(play(&mut comp), (false, false), "nothing recorded, nothing played");
        shared.attach();
        assert!(shared.has_pending_work(), "a page at rest draws once for it");
        assert_eq!(play(&mut comp), (true, true));
        assert!(!shared.has_pending_work());
        shared.attached.store(false, Ordering::Release);
        assert_eq!(play(&mut comp), (false, false), "and again nothing when it has left");
        drop(t);
    }

    #[test]
    fn command_errors_carry_their_cause() {
        let mut p = Provider::new(Arc::default(), Default::default(), lapis_host::session::current());
        let mut events = Vec::new();
        let mut code = |method: &str, params: Value| {
            UiDomains::command(&mut p, &ui::Command { id: 1, owner: "o", method, params }, &mut events).unwrap_err().code
        };
        assert_eq!(code("Lith.noSuchMethod", value!({})), ui::ErrorCode::UnknownMethod);
        assert_eq!(code("Lith.interact", value!({})), ui::ErrorCode::State, "no UI tree committed yet");
        assert_eq!(code("Overlay.setInspectMode", value!({})), ui::ErrorCode::InvalidParams, "missing mode");
    }

    fn snapshot(root: u64, tree: &[(u64, &[u64])]) -> DomSnapshot {
        let nodes = tree.iter().map(|&(h, c)| (h, DomNode { flags: 0, inline_clipped: false, kind: 1, semantic: None, children: c.to_vec(), text: None, source: None, inline: Vec::new(), style: None, rule: None })).collect();
        DomSnapshot::new(1, root, nodes)
    }

    fn provider(s: DomSnapshot) -> Provider {
        let shared = Arc::new(Shared::default());
        *shared.snapshot.lock() = Some(Arc::new(s));
        Provider::new(shared, Default::default(), lapis_host::session::current())
    }

    /// A compositor of which only the tree is real. It counts how often the tree is read.
    struct App { ui: crate::ui::tree::Ui, root: i64, inspect: Inspect, reads: Cell<usize> }
    impl Source for App {
        fn scene(&self) -> Scene<'_> {
            self.reads.set(self.reads.get() + 1);
            Scene { ui: &self.ui, root: self.root, semantics: None, session: None, probe: Some(&self.inspect) }
        }
    }
    /// The app at a fixed address, as a managed object is, and a provider that reads it.
    fn app(nodes: usize) -> (*mut App, Provider) {
        let mut ui = crate::ui::tree::Ui::new();
        let root = ui.create_element(1);
        let mut live = Live { shared: Arc::default(), source: Default::default(), epoch: 1, prune_at: 1024, sources: HashMap::new(), classes: HashMap::new(), sites: HashMap::new() };
        let mut parents = vec![root];
        for i in 1..nodes {
            let text = i % 4 == 3;
            let h = if text { ui.create_text("Label text".encode_utf16().collect::<Vec<u16>>()) } else { ui.create_element(1) };
            ui.insert(parents[parents.len() / 2], h, 0);
            live.sources.insert(h as u64, Location { script_id: "12".into(), url: "file:///home/someone/project/src/components/main.tsx".into(), line: i as u32, column: 4 });
            if !text { parents.push(h); }
        }
        let p = Provider::new(live.shared.clone(), live.source.clone(), lapis_host::session::current());
        (Box::into_raw(Box::new(App { ui, root, inspect: Inspect(Some(live)), reads: Cell::new(0) })), p)
    }
    fn commit(app: *mut App) {
        let source: NonNull<dyn Source> = NonNull::new(app).unwrap();
        // SAFETY: app comes from Box::into_raw in app() and no other reference is live.
        let app = unsafe { &mut *app };
        app.inspect.0.as_mut().unwrap().publish(&app.ui, source);
    }
    /// The event loop is idle: how often it read the tree.
    fn idle(app: *mut App, p: &mut Provider) -> usize {
        // SAFETY: app stays allocated until the test drops it; only shared reads here.
        let before = unsafe { &*app }.reads.get();
        for _ in 0..3 { UiDomains::sync(p, &mut Vec::new()); }
        unsafe { &*app }.reads.get() - before
    }

    #[test]
    fn scenes_nobody_looks_at_build_no_tree() {
        let (app, mut p) = app(5);
        // SAFETY: app is live until the drop below; the borrow ends before the next use of app.
        let grow = || { let a = unsafe { &mut *app }; let h = a.ui.create_element(1); a.ui.insert(a.root, h, 0); commit(app); h as u64 };
        let count = |r: &Value| r.field("root").field("children").at(0).field("childNodeCount").as_u64().unwrap();
        assert!(send(&mut p, "a", "DOM.getDocument", value!({})).0.is_err(), "no scene yet");
        commit(app);
        grow();
        assert_eq!(idle(app, &mut p), 0);
        // The first look sees the scene on screen, a single look leaves nothing behind.
        let first = count(&send(&mut p, "a", "DOM.getDocument", value!({"depth":-1,"once":true})).0.unwrap());
        grow();
        assert_eq!(idle(app, &mut p), 0);
        assert!(p.shared.snapshot().is_none(), "the old tree is not kept");
        let second = count(&send(&mut p, "a", "DOM.getDocument", value!({"depth":-1,"once":true})).0.unwrap());
        assert_eq!(second, first + 1, "never an old tree");
        // A client with a document hears of every change, at the price of one tree for each scene.
        send(&mut p, "a", "DOM.getDocument", value!({"depth":-1})).0.unwrap();
        let h = grow();
        let mut events = Vec::new();
        UiDomains::sync(&mut p, &mut events);
        assert_eq!(events[0].params.field("node").field("backendNodeId"), &value!(h));
        assert_eq!(idle(app, &mut p), 0, "one scene, one tree");
        send(&mut p, "b", "DOM.getDocument", value!({"depth":-1})).0.unwrap();
        send(&mut p, "b", "DOM.disable", value!({})).0.unwrap();
        grow();
        assert_eq!(idle(app, &mut p), 1, "one of two clients is left");
        p.disconnect("a");
        grow();
        assert_eq!(idle(app, &mut p), 0, "the last one left");
        // The element picker needs the tree on T0, at once and after every scene.
        send(&mut p, "a", "Overlay.setInspectMode", value!({"mode":"searchForNode"})).0.unwrap();
        assert!(p.shared.snapshot().is_some());
        let h = grow();
        assert!(p.shared.snapshot().is_some(), "T0 can pick until T1 has the new tree");
        assert_eq!(idle(app, &mut p), 1);
        assert!(p.shared.snapshot().unwrap().nodes.contains_key(&h));
        p.disconnect("a");
        grow();
        assert_eq!(idle(app, &mut p), 0);
        // SAFETY: from Box::into_raw, dropped once, not used afterwards.
        drop(unsafe { Box::from_raw(app) });
        assert!(p.scene().is_none(), "the compositor is gone");
        assert!(send(&mut p, "a", "DOM.getDocument", value!({})).0.is_err());
    }

    /// The accessibility tree is kept while somebody reads roles, whichever way they came, and asks for the frame that builds it.
    #[test]
    fn roles_are_kept_for_their_readers_only() {
        let host: Arc<lapis_host::session::WindowHostEndpoint> = Arc::default();
        let _scope = lapis_host::session::enter(host.clone());
        let mut p = provider(snapshot(1, &[(1, &[])]));
        let a11y = crate::a11y::host();
        let look = || value!({"once":true,"roles":true});
        send(&mut p, "a", "DOM.getDocument", value!({"once":true})).0.unwrap();
        assert!(!a11y.wanted() && !host.take_frame_request(), "a look without roles");
        for (method, params) in [("DOM.enable", value!({})), ("DOM.getDocument", value!({})), ("DOM.getDocument", look())] {
            send(&mut p, "a", method, params).0.unwrap();
            assert!(a11y.wanted() && a11y.take_need_full() && host.take_frame_request(), "{method}");
            send(&mut p, "b", "DOM.enable", value!({})).0.unwrap();
            assert!(!host.take_frame_request(), "it is there already");
            send(&mut p, "a", "DOM.disable", value!({})).0.unwrap();
            assert!(a11y.wanted(), "b still reads");
            p.disconnect("b");
            assert!(!a11y.wanted() && host.take_frame_request(), "{method}");
        }
        let pending = |p: &mut Provider| send(p, "a", "DOM.getDocument", look()).0.unwrap().field("rolesPending").as_bool();
        assert_eq!(pending(&mut p), Some(true), "no frame yet");
        let mut s = snapshot(1, &[(1, &[])]);
        s.nodes.get_mut(&1).unwrap().semantic = Some(("window".into(), String::new()));
        *p.shared.snapshot.lock() = Some(Arc::new(s));
        assert_eq!(pending(&mut p), None);
        drop(p);
        assert!(!a11y.wanted(), "the session ended");
    }

    #[test]
    fn records_of_retired_nodes_go_without_a_client() {
        let (app, _p) = app(1);
        for i in 0..5000 {
            // SAFETY: app is live until the drop below; no other reference is live here.
            let a = unsafe { &mut *app };
            let l = Location { script_id: "1".into(), url: String::new(), line: 0, column: 0 };
            a.inspect.0.as_mut().unwrap().sources.insert(1 << 40 | i, l);
            commit(app);
        }
        assert!(unsafe { &*app }.inspect.0.as_ref().unwrap().sources.len() < 1024);
        // SAFETY: from Box::into_raw, dropped once, not used afterwards.
        drop(unsafe { Box::from_raw(app) });
    }

    fn send(p: &mut Provider, owner: &str, method: &str, params: Value) -> (ui::Reply, Vec<UiEvent>) {
        let mut events = Vec::new();
        (UiDomains::command(p, &ui::Command { id: 1, owner, method, params }, &mut events), events)
    }

    #[test]
    fn children_of_a_node_the_client_never_saw() {
        let mut p = provider(snapshot(1, &[(1, &[2]), (2, &[3]), (3, &[])]));
        send(&mut p, "o", "DOM.getDocument", value!({"depth":0})).0.unwrap();
        let (reply, events) = send(&mut p, "o", "DOM.requestChildNodes", value!({"backendNodeId":2}));
        reply.unwrap();
        assert_eq!(events[0].params.field("nodes").at(0).field("backendNodeId"), &value!(3));
        assert_eq!(events[0].params.field("parentId"), &value!(p.clients["o"].ids[&2]));
        assert!(send(&mut p, "o", "DOM.requestChildNodes", value!({"backendNodeId":9})).0.is_err());
    }

    #[test]
    fn a_highlight_leaves_with_the_client_that_set_it() {
        let mut p = provider(snapshot(1, &[(1, &[])]));
        let shown = |p: &Provider| p.shared.highlight.load(Ordering::Acquire);
        let mark = |p: &mut Provider| send(p, "a", "Overlay.highlightNode", value!({"backendNodeId":1})).0.unwrap();
        mark(&mut p);
        assert!(p.shared.has_pending_work(), "a window at rest must draw it");
        p.shared.render(&|_| Some([0., 0., 1., 1.]), None, &mut |_, _, _| {});
        assert!(!p.shared.has_pending_work());
        p.disconnect("b");
        send(&mut p, "b", "Overlay.disable", value!({})).0.unwrap();
        assert_eq!(shown(&p), 1, "another client's highlight stays");
        send(&mut p, "a", "Overlay.disable", value!({})).0.unwrap();
        assert_eq!(shown(&p), 0);
        assert!(p.shared.has_pending_work(), "and must draw it away");
        mark(&mut p);
        p.disconnect("a");
        assert_eq!(shown(&p), 0);
    }

    #[test]
    fn expanded_subtrees_receive_minimal_updates() {
        let mut c = Client::default();
        let a = snapshot(1, &[(1, &[2, 3]), (2, &[]), (3, &[4]), (4, &[])]);
        let doc = c.node(&a, DOCUMENT, 2);
        assert_eq!(doc.field("children").at(0).field("children").as_array().unwrap().len(), 2);
        // 3 was sent with a count only; 2 is removed, 5 is inserted after 3.
        let b = snapshot(1, &[(1, &[3, 5]), (3, &[4, 6]), (4, &[]), (5, &[]), (6, &[])]);
        let mut events = Vec::new();
        c.sync("o", &b, &mut events);
        let methods: Vec<&str> = events.iter().map(|e| e.method.as_ref()).collect();
        assert_eq!(methods, ["DOM.childNodeRemoved", "DOM.childNodeInserted", "DOM.childNodeCountUpdated"]);
        assert_eq!(events[1].params.field("previousNodeId"), &value!(c.ids[&3]));
        assert!(!c.ids.contains_key(&2));
        // A reorder of surviving children is remove + insert of the whole list.
        let r = snapshot(1, &[(1, &[5, 3]), (3, &[4, 6]), (4, &[]), (5, &[]), (6, &[])]);
        events.clear();
        c.sync("o", &r, &mut events);
        assert_eq!(events.iter().filter(|e| e.method == "DOM.childNodeInserted").count(), 2);
    }

    #[test]
    fn pick_prefers_the_deepest_topmost_node() {
        let s = snapshot(1, &[(1, &[2, 3]), (2, &[]), (3, &[])]);
        let rect = |h: u64| match h { 1 => Some([0., 0., 100., 100.]), 2 => Some([10., 10., 50., 50.]), 3 => Some([40., 40., 50., 50.]), _ => None };
        assert_eq!(s.pick(&rect, 45., 45.), Some(3));
        assert_eq!(s.pick(&rect, 15., 15.), Some(2));
        assert_eq!(s.pick(&rect, 95., 5.), Some(1));
        assert_eq!(s.pick(&rect, 150., 5.), None);
    }

    #[test]
    fn pick_uses_runtime_layers_visibility_and_pass_through() {
        let mut s = snapshot(1, &[(1, &[2, 3]), (2, &[]), (3, &[])]);
        let rect = |_| Some([0., 0., 100., 100.]);
        s.nodes.get_mut(&2).unwrap().style = Some(Box::new(StyleProps { position: 2, z_index: 5., ..Default::default() }));
        assert_eq!(s.pick(&rect, 1., 1.), Some(2));
        s.nodes.get_mut(&2).unwrap().flags = crate::ui::tree::F_PASS;
        assert_eq!(s.pick(&rect, 1., 1.), Some(3));
        s.nodes.get_mut(&3).unwrap().style = Some(Box::new(StyleProps {
            mask3: crate::ui::style::M_VISIBILITY, visibility: 1, ..Default::default()
        }));
        assert_eq!(s.pick(&rect, 1., 1.), Some(1));
    }

    #[test]
    fn pick_respects_ancestor_clips_for_scrolled_content() {
        let mut s = snapshot(1, &[(1, &[2, 3]), (2, &[]), (3, &[4]), (4, &[5]), (5, &[])]);
        let rect = |h| match h {
            1 | 2 => Some([0., 0., 160., 160.]),
            3 => Some([0., 80., 160., 32.]),
            4 | 5 => Some([0., 20., 160., 120.]),
            _ => None,
        };
        assert_eq!(s.pick(&rect, 40., 40.), Some(5)); // visible overflow
        for overflow_y in [1, 2] {
            s.nodes.get_mut(&3).unwrap().style = Some(Box::new(StyleProps { overflow_y, ..Default::default() }));
            assert_eq!(s.pick(&rect, 40., 40.), Some(2));
            assert_eq!(s.pick(&rect, 40., 80.), Some(5));
            assert_eq!(s.pick(&rect, 40., 112.), Some(2));
        }
        s.nodes.get_mut(&5).unwrap().style = Some(Box::new(StyleProps {
            position: crate::ui::tree::POS_FIXED as u8, ..Default::default()
        }));
        assert_eq!(s.pick(&rect, 40., 40.), Some(5));
    }

    #[test]
    fn t0_reports_picks_and_highlights_without_t1() {
        let shared = Shared::default();
        *shared.snapshot.lock() = Some(Arc::new(snapshot(1, &[(1, &[2]), (2, &[])])));
        shared.highlight.store(2, Ordering::Release);
        shared.picking.store(true, Ordering::Release);
        shared.picks.lock().push((1., 1.));
        let rect = |h: u64| Some(if h == 1 { [0., 0., 10., 10.] } else { [5., 5., 5., 5.] });
        let mut drawn = Vec::new();
        shared.render(&rect, None, &mut |r, _, _| drawn.push(r));
        assert_eq!(drawn, [[5., 5., 5., 5.]]);
        assert_eq!(shared.highlight.load(Ordering::Acquire), 1);
        // A pick leaves inspect mode.
        assert!(!shared.picking.load(Ordering::Acquire));
        // Inspect mode follows the pointer: hovering the child highlights it.
        shared.picking.store(true, Ordering::Release);
        drawn.clear();
        shared.render(&rect, Some((6., 6.)), &mut |r, _, _| drawn.push(r));
        assert_eq!(shared.highlight.load(Ordering::Acquire), 2);
        assert_eq!(drawn, [[5., 5., 5., 5.]]);
    }

    #[test]
    fn platform_press_in_inspect_mode_is_consumed_with_its_release() {
        use crate::wire::PointerPhase::{Down, Move, Up};
        let shared = Shared::default();
        *shared.snapshot.lock() = Some(Arc::new(snapshot(1, &[(1, &[2]), (2, &[])])));
        let rect = |h: u64| Some(if h == 1 { [0., 0., 10., 10.] } else { [5., 5., 5., 5.] });
        assert!(!shared.consume(Down, 6., 6.), "outside inspect mode the app gets the pointer");
        assert!(!shared.consume(Up, 6., 6.));
        shared.picking.store(true, Ordering::Release);
        assert!(shared.consume(Move, 6., 6.));
        assert!(shared.consume(Down, 6., 6.));
        shared.render(&rect, None, &mut |_, _, _| {});
        assert_eq!(shared.highlight.load(Ordering::Acquire), 2);
        assert!(!shared.picking.load(Ordering::Acquire));
        // The release of the picking press is swallowed; the next press is the app's again.
        assert!(shared.consume(Move, 7., 7.));
        assert!(shared.consume(Up, 7., 7.));
        assert!(!shared.consume(Down, 7., 7.));
        // A press the app has had keeps its release, also when inspect mode begins in between.
        shared.picking.store(true, Ordering::Release);
        assert!(!shared.consume(Up, 7., 7.));
    }

    #[test]
    fn release_before_pick_frame_does_not_swallow_next_press() {
        use crate::wire::PointerPhase::{Cancel, Down, Up};
        for end in [Up, Cancel] {
            let shared = Shared::default();
            *shared.snapshot.lock() = Some(Arc::new(snapshot(1, &[(1, &[])])));
            shared.picking.store(true, Ordering::Release);
            assert!(shared.consume(Down, 2., 2.));
            assert!(shared.consume(end, 2., 2.));
            shared.render(&|_| Some([0., 0., 8., 8.]), None, &mut |_, _, _| {});
            assert!(!shared.picking.load(Ordering::Acquire));
            assert!(!shared.consume(Down, 2., 2.));
        }
    }

    #[test]
    fn inline_styles_for_node_returns_editable_sheet() {
        let s = snapshot(1, &[(1, &[])]);
        let shared = Shared::default();
        let result = css::command(&shared, &s, Ok(1), "CSS.getInlineStylesForNode", &value!({})).unwrap();
        assert_eq!(result.field("inlineStyle").field("styleSheetId"), &value!("lith-inline-1"));
        assert_eq!(result.field("inlineStyle").field("range").field("startColumn"), &value!(0));
        assert_eq!(result.get("matchedCSSRules"), None);
    }

    #[test]
    fn platform_samples_arbitrate_and_cdp_mouse_events_reach_t0_outside_pick_mode() {
        use crate::wire::PointerPhase::{Down, Move, Up};
        let shared = Shared::default();
        assert_eq!(shared.cursor().source, cursor::Source::None);
        shared.consume(Move, 5., 6.);
        assert_eq!((shared.cursor().source, shared.cursor().x), (cursor::Source::Real, 5.));
        shared.inject(Move, 30., 40.);
        assert_eq!((shared.cursor().source, shared.cursor().y), (cursor::Source::Virtual, 40.));
        shared.consume(Move, 6., 6.);
        assert_eq!(shared.cursor().source, cursor::Source::Real);
        // T0 plays injected samples in order, then reports a finished drag once.
        shared.injected.lock().extend([(Down, 1., 1.), (Up, 1., 1.)]);
        *shared.drag.lock() = Some(cursor::Drag::new((0., 0.), (8., 0.), 16.));
        let (samples, done) = shared.take_samples(100.);
        assert!(!done);
        assert_eq!(samples.iter().map(|s| s.0).take(2).collect::<Vec<_>>(), [Down, Up]);
        let (rest, done) = shared.take_samples(200.);
        assert!(done && rest.last().map(|s| s.0) == Some(Up));
        assert!(shared.drag.lock().is_none());
    }
}
