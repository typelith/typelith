//! The compositor (T0) side of accessibility: implements lapis-host's
//! [`lapis_host::a11y::A11yHost`], answering the adapter on Platform Main without ever waiting for the UI worker or calling TS.
//!
//! - **Activation**: the adapter's first query calls [`A11yHost::activate`], which sets a flag. The UI worker asks [`Host::wanted`] each frame and, the first time it is true,
//!   builds TS's semantic tree and sends a full update. `LITH_UI_A11Y=1` forces it on (headless tests).
//! - **Mailbox**: the UI worker puts the assembled `TreeUpdate` ([`crate::ui::semantics::Outgoing`]) and announcements in, then calls `lapis_host::a11y::wake()`.
//!   Platform Main takes them in order in `take` and hands them to the adapter. Where Platform Main is the UI worker thread (macOS), `wake` takes them on the spot.
//! - **Actions**: a screen reader's `ActionRequest` is only queued: a kind 22 event goes into the platform input queue (id = handle, seq = action code, a / b = coordinates or value).
//!   `SetValue` / `ReplaceSelectedText` queue the target and string together, and the event's a carries the record number. A lost notification cannot make the next one read a wrong value.
//! - **Scroll correction**: the compositor writes the presented offsets of watched scroll containers (full handles) into the session's scroll table each frame (watched only after activation, a few
//!   integers). When the sequence changes, a Platform Main timer sends an update with only those containers, at most every 100 ms, and one last time after they stop. The compositor knows no semantics and the UI worker takes no part.
#![forbid(unsafe_code)]

use crate::ui::semantics::{scrolled, Outgoing, ScrollInfo};
use accesskit::{ActionData, ActionRequest, NodeId, TreeUpdate};
use lapis_host::a11y::{A11yHost, Delivery};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use parking_lot::Mutex;

/// Event kind of screen reader actions in the platform input queue (numbered with the text editing and gesture events; platformInput in packages/lapis/src/host/native/app.ts).
pub const INPUT_A11Y_ACTION: u32 = 22;
/// Minimum interval between scroll corrections (ms): at most 10 per second.
pub const SCROLL_INTERVAL_MS: f64 = 100.0;


// ───────── Scroll table written by the compositor (T0 → Platform Main) ─────────

/// Presented offsets (points) of watched scroll containers. The compositor writes it each frame, the Platform Main timer reads it; the sequence increases when any offset changes.
#[derive(Default)]
pub struct ScrollTable {
    pub handles: Vec<u64>,
    pub offsets: HashMap<u64, [f64; 2]>,
    pub seq: u64,
}

#[derive(Default)]
pub(crate) struct SessionUi {
    scrolls: Mutex<ScrollTable>,
    watching: AtomicBool,
    host: OnceLock<Arc<Host>>,
    #[cfg(lapis_text)]
    pub engine: OnceLock<crate::systext::Engine>, #[cfg(lith_inspect)] pub(crate) inspect: Arc<crate::inspect::Shared>,
}
pub(crate) fn ui() -> Arc<SessionUi> {
    lapis_host::session::current().ui()
}

/// Compositor: whether any scroll container is watched (false without a screen reader; then `publish` costs only one more atomic read).
pub fn watching() -> bool {
    ui().watching.load(Ordering::Relaxed)
}

/// Compositor (end of `Comp::publish`): read the presented offsets of watched containers; `offset(handle)` reads the compositor's node table.
pub fn publish_scrolls(offset: impl Fn(u64) -> Option<[f64; 2]>) {
    let ui = ui();
    let mut t = ui.scrolls.lock();
    let mut changed = false;
    for i in 0..t.handles.len() {
        let g = t.handles[i];
        let Some(o) = offset(g) else { continue };
        if t.offsets.get(&g) != Some(&o) {
            t.offsets.insert(g, o);
            changed = true;
        }
    }
    if changed {
        t.seq += 1;
    }
}

fn watch(handles: Vec<u64>) {
    let ui = ui();
    let mut t = ui.scrolls.lock();
    t.offsets.retain(|g, _| handles.contains(g));
    ui.watching.store(!handles.is_empty(), Ordering::Relaxed);
    t.handles = handles;
}

// ───────── Host ─────────

struct SetValue {
    ticket: u64,
    target: NodeId,
    handle: u64,
    value: String,
}

#[derive(Default)]
struct State {
    targets: HashMap<NodeId, i64>,
    /// The adapter is active (a screen reader has queried it)
    active: bool,
    /// A client of the inspector reads the tree
    #[cfg(lith_inspect)]
    inspected: bool,
    /// The UI worker must send a full tree next frame (activation, adapter rebuilt)
    need_full: bool,
    mailbox: VecDeque<Delivery>,
    set_values: VecDeque<SetValue>,
    last_ticket: u64,
    /// Text line tables of inputs (from the last assembly; a screen reader's `SetTextSelection` maps back to UTF-16 with them)
    runs: HashMap<NodeId, Vec<crate::ui::semantics_text::RunTable>>,
    /// Focus last sent (corrections carry it too)
    focus: Option<NodeId>,
    /// Last full node of each scroll container (from the UI worker; a correction clones it and changes only transform and bounds)
    scrolls: HashMap<NodeId, ScrollInfo>,
    /// Scroll table sequence seen at the last correction, and its time
    seen_seq: u64,
    last_fix: f64,
    /// The sequence changed and the final correction after stopping is still owed
    settling: bool,
}

/// The accessibility host (one per session).
pub struct Host {
    state: Mutex<State>,
    forced: bool,
}


/// The host (created and registered with lapis-host on first call).
pub fn host() -> Arc<Host> {
    ui().host.get_or_init(|| {
        let h = Arc::new(Host {
            state: Mutex::new(State::default()),
            forced: std::env::var_os("LITH_UI_A11Y").is_some_and(|v| v == "1"),
        });
        lapis_host::a11y::set_host(Some(h.clone() as Arc<dyn A11yHost>));
        h
    }).clone()
}

impl Host {
    /// UI worker: whether to (keep) maintaining the semantic tree: a screen reader has activated it, a client of the inspector reads
    /// it, or `LITH_UI_A11Y=1`.
    pub fn wanted(&self) -> bool {
        let s = self.state.lock();
        #[cfg(lith_inspect)]
        if s.inspected { return true; }
        self.forced || s.active
    }
    /// The first client of the inspector came, or the last one left. Takes effect in the next frame.
    #[cfg(lith_inspect)]
    pub(crate) fn inspect(&self, on: bool) {
        let mut s = self.state.lock();
        s.need_full |= on;
        s.inspected = on;
    }
    /// UI worker: nobody wants the tree any more, and what was kept of it goes.
    pub(crate) fn forget(&self) {
        {
            let mut s = self.state.lock();
            s.targets.clear();
            s.runs.clear();
            s.scrolls.clear();
            s.set_values.clear();
            s.focus = None;
        }
        watch(Vec::new());
    }
    /// UI worker: the adapter wants a full tree (takes the flag).
    pub fn take_need_full(&self) -> bool {
        std::mem::take(&mut self.state.lock().need_full)
    }
    /// UI worker: put the result of one assembly in the mailbox and keep copies of scroll containers for corrections. The caller then calls `lapis_host::a11y::wake()`.
    pub fn push(&self, out: Outgoing) {
        let handles = {
            let mut s = self.state.lock();
            s.set_values.retain(|r| out.targets.get(&r.target).is_some_and(|&h| h as u64 == r.handle));
            s.targets = out.targets;
            // Both are of the whole tree in every assembly; only `update` is a difference.
            s.runs = out.runs;
            s.focus = Some(out.update.focus);
            s.scrolls = out.scrolls.into_iter().map(|info| (info.id, info)).collect();
            // Without a screen reader nothing empties the mailbox. The one that comes later is sent the whole tree.
            if self.forced || s.active { s.mailbox.push_back(Delivery::Update(out.update)); }
            let mut g: Vec<u64> = s.scrolls.values().map(|i| i.handle).collect();
            g.sort_unstable();
            g.dedup();
            g
        };
        watch(handles);
    }
    /// UI worker: one announcement, queued after the updates already in the mailbox.
    pub fn announce(&self, text: String, assertive: bool) {
        let mut s = self.state.lock();
        if self.forced || s.active { s.mailbox.push_back(Delivery::Announce { text, assertive }); }
    }
    /// Inspect enters the same target-validated queue as an AT action. The
    /// event itself goes into T1's EventSeg, including in headless sessions.
    #[cfg(lith_inspect)]
    pub(crate) fn inspect_action(&self, handle: u64, action: accesskit::Action, value: Option<&str>) -> Option<crate::wire::Event> {
        let target_node = self.state.lock().targets.iter()
            .find_map(|(&id, &h)| (h as u64 == handle).then_some(id))?;
        let (id, seq, a, b) = self.enqueue_action(&ActionRequest {
            action, target_tree: accesskit::TreeId::ROOT, target_node,
            data: value.map(|text| ActionData::Value(text.into())),
        })?;
        Some(crate::wire::Event { kind: INPUT_A11Y_ACTION, id: id as u32, high: (id >> 32) as u32,
            seq, a, b, ..Default::default() })
    }
    /// Return the matching kind 22 notification.
    fn enqueue_action(&self, req: &ActionRequest) -> Option<(u64, u32, f64, f64)> {
        let (_, code, a, b, text) = encode_action(req)?;
        let mut s = self.state.lock();
        let handle = *s.targets.get(&req.target_node)? as u64;
        if let Some(ActionData::SetTextSelection(sel)) = &req.data {
            // Text position (line node, character index) → UTF-16 offset of EditCore; dropped if the line table is not this input's
            let runs = s.runs.get(&req.target_node)?;
            let a = crate::ui::semantics_text::offset(runs, sel.anchor)?;
            let b = crate::ui::semantics_text::offset(runs, sel.focus)?;
            return Some((handle, code, f64::from(a), f64::from(b)));
        }
        if let Some(value) = text {
            // a is an f64, so the record number stays an exactly representable integer.
            s.last_ticket = (s.last_ticket % ((1 << 53) - 1)) + 1;
            let ticket = s.last_ticket;
            s.set_values.push_back(SetValue { ticket, target: req.target_node, handle, value });
            Some((handle, code, ticket as f64, 0.0))
        } else {
            Some((handle, code, a, b))
        }
    }
    /// Both event queues may drop notifications. Accept only a matching record number and target, and reclaim earlier undelivered records in platform FIFO order.
    pub(crate) fn take_set_value(&self, handle: u64, ticket: f64) -> Option<String> {
        let mut state = self.state.lock();
        let queue = &mut state.set_values;
        let index = queue.iter().position(|r| r.ticket as f64 == ticket && r.handle == handle)?;
        queue.drain(..index);
        let record = queue.pop_front()?;
        let current = *state.targets.get(&record.target)? as u64;
        (current == record.handle).then_some(record.value)
    }

    /// Scroll correction (Platform Main): send one when the table sequence changed and 100 ms passed since the last; send a last one when the sequence stops changing.
    fn scroll_fix(&self, s: &mut State, now: f64) -> Option<TreeUpdate> {
        let (seq, offsets) = {
            let ui = ui();
            let t = ui.scrolls.lock();
            (t.seq, t.offsets.clone())
        };
        let moved = seq != s.seen_seq;
        if moved {
            s.settling = true;
        }
        if !s.settling || now - s.last_fix < SCROLL_INTERVAL_MS {
            return None;
        }
        s.seen_seq = seq;
        s.last_fix = now;
        if !moved {
            // The sequence did not change in the last interval: this is the final one after stopping
            s.settling = false;
        }
        let focus = s.focus?;
        let mut nodes = Vec::new();
        for info in s.scrolls.values_mut() {
            let Some(o) = offsets.get(&info.handle) else { continue };
            let cur = [info.node.scroll_x().unwrap_or(0.0), info.node.scroll_y().unwrap_or(0.0)];
            if cur == *o {
                continue;
            }
            scrolled(&mut info.node, info.logical, *o);
            nodes.push((info.id, info.node.clone()));
        }
        if nodes.is_empty() {
            return None;
        }
        Some(TreeUpdate { nodes, tree: None, tree_id: accesskit::TreeId::ROOT, focus })
    }
}

/// Platform input queue (platform/mod.rs; platforms without a window have no screen reader actions).
fn push_input(kind: u32, id: u64, seq: u32, a: f64, b: f64) {
    #[cfg(lapis_window)]
    crate::platform::push_input(kind, id, seq, a, b);
    #[cfg(not(lapis_window))]
    let _ = (kind, id, seq, a, b);
}

/// Screen reader action → (handle, action code, a, b, string); None for actions not supported.
pub fn encode_action(req: &ActionRequest) -> Option<(u32, u32, f64, f64, Option<String>)> {
    let code = crate::ui::semantics::action_code(req.action)?;
    let handle = req.target_node.0 as u32;
    if matches!(req.action, accesskit::Action::SetValue | accesskit::Action::ReplaceSelectedText) {
        let value = match &req.data {
            Some(ActionData::Value(v)) => v.to_string(),
            Some(ActionData::NumericValue(v)) if v.is_finite() => v.to_string(),
            _ => return None,
        };
        return Some((handle, code, 0.0, 0.0, Some(value)));
    }
    let (a, b) = match &req.data {
        Some(ActionData::ScrollToPoint(p)) | Some(ActionData::SetScrollOffset(p)) => (p.x, p.y),
        _ => (0.0, 0.0),
    };
    Some((handle, code, a, b, None))
}

impl A11yHost for Host {
    fn activate(&self) {
        let mut s = self.state.lock();
        s.active = true;
        s.need_full = true;
    }
    fn action(&self, req: ActionRequest) {
        if let Some((handle, code, a, b)) = self.enqueue_action(&req) {
            push_input(INPUT_A11Y_ACTION, handle, code, a, b);
        }
    }
    fn take(&self, now_ms: f64) -> Vec<Delivery> {
        let mut s = self.state.lock();
        let mut out: Vec<Delivery> = s.mailbox.drain(..).collect();
        if let Some(u) = self.scroll_fix(&mut s, now_ms) {
            out.push(Delivery::Update(u));
        }
        out
    }
    fn take_initial(&self) -> Option<TreeUpdate> {
        // The last full tree supersedes what came before it (an AT was not listening yet); what came
        // after it stays for the next `take`
        let mut s = self.state.lock();
        let last = s.mailbox.iter().rposition(|d| matches!(d, Delivery::Update(u) if u.tree.is_some()))?;
        let item = s.mailbox.drain(..=last).next_back();
        match item {
            Some(Delivery::Update(u)) => Some(u),
            _ => None,
        }
    }
}

/// Test only (crates/lapis/tests/a11y_mac.rs, harness = false: runs on the process main thread): build a `LithMacView` without a window and attach the
/// AccessKit adapter. The first query activates it (placeholder tree); the UI worker side assembles and pushes a full tree; read role, name and value back through NSAccessibility, press by name, and check
/// that the action entered the platform input queue as kind 22. Returns lines of a log.
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub fn mac_selftest() -> String {
    use crate::ui::semantics::{NoGeometry, Record, Semantics, F_FOCUSABLE};
    use crate::ui::tree::Ui;
    use accesskit::{Action, Role, Toggled};
    let mut log = String::new();
    let h = host();
    log += &crate::platform::a11y_selftest(0);
    log += &format!("wanted {}\n", h.wanted());
    let mut ui: Ui = Ui::default();
    let root = ui.create_element(1);
    let button = ui.create_element(3);
    let check = ui.create_element(1);
    let label = ui.create_text("已保存 0 次".encode_utf16().collect::<Vec<u16>>());
    ui.insert(root, button, 0);
    ui.insert(root, check, 0);
    ui.insert(root, label, 0);
    ui.layout(root, 200.0, 100.0);
    let control = |id, role, name: &str| Record {
        id, role, name: name.into(), flags: F_FOCUSABLE, actions: vec![Action::Focus, Action::Click], ..Default::default()
    };
    let saved = "已保存 0 次";
    let records = vec![
        Record { id: root, role: Role::Window, children: vec![button, check, label], ..Default::default() },
        control(button, Role::Button, "保存"),
        Record { checked: Some(Toggled::False), ..control(check, Role::CheckBox, "自动保存") },
        Record { id: label, role: Role::Label, name: saved.into(), value: Some(saved.into()), ..Default::default() },
    ];
    let mut sem = Semantics::new();
    sem.apply(true, root, button, &[], records);
    log += &format!("need_full {}\n", h.take_need_full());
    if let Some(out) = sem.assemble(&ui, &NoGeometry, 1.0, true) {
        h.push(out);
        lapis_host::a11y::wake();
    }
    log += &crate::platform::a11y_selftest(1);
    for (k, id, seq, _, _) in crate::platform::take_inputs() {
        log += &format!("input {k} target {} code {seq}\n", if id as i64 == button { "button" } else { "other" });
    }
    log += &crate::platform::a11y_selftest(2);
    log
}

#[cfg(test)]
mod tests {
    use super::*;
    use accesskit::{Action, Node, Point, Rect, Role};

    fn fresh() -> Host {
        Host { state: Mutex::new(State::default()), forced: false }
    }

    #[test]
    fn the_initial_tree_is_the_last_full_one_and_later_updates_stay() {
        use accesskit::TreeInfo;
        let h = fresh();
        let update = |label: &str, full: bool| {
            let mut n = Node::new(Role::Button);
            n.set_label(label);
            Delivery::Update(TreeUpdate { nodes: vec![(NodeId(1), n)], tree: full.then(|| TreeInfo::new(NodeId(1))), tree_id: accesskit::TreeId::ROOT, focus: NodeId(1) })
        };
        let label = |d: &Delivery| match d {
            Delivery::Update(u) => u.nodes[0].1.label().unwrap_or_default().to_owned(),
            Delivery::Announce { text, .. } => text.clone(),
        };
        assert!(h.take_initial().is_none());
        h.state.lock().mailbox.push_back(update("a", false));
        assert!(h.take_initial().is_none(), "no full tree yet");
        {
            let mut s = h.state.lock();
            s.mailbox.push_back(update("b", true));
            s.mailbox.push_back(Delivery::Announce { text: "c".into(), assertive: false });
            s.mailbox.push_back(update("d", true));
            s.mailbox.push_back(update("e", false));
            s.mailbox.push_back(Delivery::Announce { text: "f".into(), assertive: true });
        }
        let first = h.take_initial().expect("a full tree");
        assert_eq!(first.nodes[0].1.label(), Some("d"));
        assert!(first.tree.is_some());
        let rest: Vec<String> = h.take(0.0).iter().map(label).collect();
        assert_eq!(rest, ["e", "f"]);
    }

    #[test]
    fn activation_requests_a_full_tree() {
        let h = fresh();
        assert!(!h.wanted());
        h.activate();
        assert!(h.wanted());
        assert!(h.take_need_full());
        assert!(!h.take_need_full());
    }

    #[test]
    fn actions_carry_the_handle_code_and_data() {
        let req = |action, data| ActionRequest {
            action,
            target_tree: accesskit::TreeId::ROOT,
            target_node: NodeId((3u64 << 32) | 0x0010_0005),
            data,
        };
        let (h, code, ..) = encode_action(&req(Action::Click, None)).unwrap();
        assert_eq!((h, code), (0x0010_0005, 0));
        let (_, code, _, _, text) = encode_action(&req(Action::SetValue, Some(ActionData::Value("abc".into())))).unwrap();
        assert_eq!((code, text.as_deref()), (7, Some("abc")));
        let (_, _, a, b, _) = encode_action(&req(Action::SetScrollOffset, Some(ActionData::SetScrollOffset(Point::new(3.0, 40.0))))).unwrap();
        assert_eq!((a, b), (3.0, 40.0));
        let (_, code, _, _, text) = encode_action(&req(Action::ReplaceSelectedText, Some(ActionData::Value("é".into())))).unwrap();
        assert_eq!((code, text.as_deref()), (17, Some("é")));
        assert!(encode_action(&req(Action::CustomAction, None)).is_none());
    }

    #[test]
    fn dropped_set_value_does_not_shift_the_next_value() {
        let h = fresh();
        h.state.lock().targets.insert(NodeId(5), 5);
        let set = |value: &str| h.enqueue_action(&ActionRequest {
            action: Action::SetValue,
            target_tree: accesskit::TreeId::ROOT,
            target_node: NodeId(5),
            data: Some(ActionData::Value(value.into())),
        }).unwrap();
        let (_, _, lost, _) = set("lost");
        let (handle, code, ticket, _) = set("next");
        assert_eq!((handle, code), (5, 7));
        // Only the second notification is delivered: even with the same target, only the second value may be read.
        assert_eq!(h.take_set_value(6, ticket), None);
        assert_eq!(h.take_set_value(5, ticket).as_deref(), Some("next"));
        assert_eq!(h.take_set_value(5, lost), None);
        assert_eq!(h.take_set_value(5, ticket), None);
    }

    #[test]
    fn stale_set_value_cannot_clear_or_consume_a_live_edit() {
        let h = fresh();
        h.state.lock().targets.insert(NodeId(5), 5);
        let send = |action, data| h.enqueue_action(&ActionRequest {
            action,
            target_tree: accesskit::TreeId::ROOT,
            target_node: NodeId(5),
            data,
        }).unwrap();
        send(Action::Click, Some(ActionData::Value("ignored".into())));
        for _ in 0..crate::wire::EVENT_CAP {
            send(Action::SetValue, Some(ActionData::NumericValue(1.25)));
        }
        send(Action::SetValue, Some(ActionData::Value("".into())));
        assert_eq!(h.take_set_value(5, 1.0).as_deref(), Some("1.25"));
        assert_eq!(h.take_set_value(5, 1.0), None);
        assert_eq!(h.take_set_value(5, 2.0).as_deref(), Some("1.25"));
        assert_eq!(h.take_set_value(5, f64::from(crate::wire::EVENT_CAP) + 1.0).as_deref(), Some(""));
    }

    #[test]
    fn removed_target_cannot_set_a_reused_handle() {
        let h = fresh();
        h.state.lock().targets.insert(NodeId(5), 5);
        let (handle, _, ticket, _) = h.enqueue_action(&ActionRequest {
            action: Action::SetValue,
            target_tree: accesskit::TreeId::ROOT,
            target_node: NodeId(5),
            data: Some(ActionData::Value("old".into())),
        }).unwrap();
        h.state.lock().targets = HashMap::from([(NodeId(9), 5)]);
        assert_eq!(h.take_set_value(handle, ticket), None);
    }

    #[test]
    fn a_text_selection_becomes_utf16_offsets() {
        use crate::ui::semantics_text::{position, run_id, RunTable};
        let h = fresh();
        let input = NodeId(4);
        let runs = vec![RunTable { id: run_id(NodeId(4), 0), starts: vec![0, 1, 2, 3] }, RunTable { id: run_id(NodeId(4), 1), starts: vec![3, 4, 5] }];
        let sel = accesskit::TextSelection { anchor: position(&runs, 1).unwrap(), focus: position(&runs, 4).unwrap() };
        h.push(Outgoing {
            targets: HashMap::from([(input, 40)]),
            update: TreeUpdate { nodes: vec![], tree: None, tree_id: accesskit::TreeId::ROOT, focus: NodeId(1) },
            scrolls: vec![],
            full: false,
            runs: HashMap::from([(input, runs)]),
        });
        let req = ActionRequest { action: Action::SetTextSelection, target_tree: accesskit::TreeId::ROOT, target_node: input, data: Some(ActionData::SetTextSelection(sel)) };
        assert_eq!(h.enqueue_action(&req), Some((40, 16, 1.0, 4.0)));
        // a position on another input's line is dropped
        let other = accesskit::TextPosition { node: NodeId(99), character_index: 0 };
        let bad = ActionRequest { data: Some(ActionData::SetTextSelection(accesskit::TextSelection { anchor: other, focus: other })), ..req };
        assert_eq!(h.enqueue_action(&bad), None);
    }

    #[test]
    fn scroll_corrections_are_rate_limited_and_settle() {
        let h = fresh();
        h.activate();
        let id = NodeId(9);
        let mut node = Node::new(Role::ScrollView);
        let logical = Rect::new(0.0, 100.0, 200.0, 300.0);
        scrolled(&mut node, logical, [0.0, 0.0]);
        let assembly = |handle| Outgoing {
            targets: HashMap::new(),
            update: TreeUpdate { nodes: vec![], tree: None, tree_id: accesskit::TreeId::ROOT, focus: NodeId(1) },
            scrolls: vec![ScrollInfo { id, handle, logical, node: node.clone() }],
            full: false,
            runs: HashMap::new(),
        };
        h.push(assembly(77));
        assert!(watching());
        assert_eq!(h.take(0.0).len(), 1, "the mailbox update");
        // The compositor scrolls to 30: the first correction goes at once
        publish_scrolls(|g| (g == 77).then_some([0.0, 30.0]));
        let out = h.take(1000.0);
        assert_eq!(out.len(), 1);
        let Delivery::Update(u) = &out[0] else { panic!() };
        assert_eq!(u.nodes[0].1.scroll_y(), Some(30.0));
        assert_eq!(u.nodes[0].1.bounds().map(|b| b.y0), Some(130.0));
        // Moves again after 50 ms: under 100 ms, nothing sent
        publish_scrolls(|g| (g == 77).then_some([0.0, 60.0]));
        assert!(h.take(1050.0).is_empty());
        // After 100 ms: send 60
        let out = h.take(1100.0);
        let Delivery::Update(u) = &out[0] else { panic!() };
        assert_eq!(u.nodes[0].1.scroll_y(), Some(60.0));
        // Stopped: one more interval later no new offset and no repeated update; then silent
        assert!(h.take(1200.0).is_empty());
        assert!(h.take(1400.0).is_empty());
        publish_scrolls(|_| Some([0., 80.]));
        let replacement = (1_u64 << 32) | 77;
        h.push(assembly(replacement));
        assert_eq!(h.take(1500.).len(), 1, "no correction from the old generation");
        publish_scrolls(|h| (h == replacement).then_some([0., 10.]));
        let out = h.take(1600.);
        let Delivery::Update(u) = &out[0] else { panic!() };
        assert_eq!(u.nodes[0].1.scroll_y(), Some(10.));
        // The next assembly has no scroll container and no text field left: nothing of the page that is gone stays.
        h.state.lock().runs.insert(id, vec![]);
        for _ in 0..3 {
            h.push(Outgoing {
                targets: HashMap::new(),
                update: TreeUpdate { nodes: vec![], tree: None, tree_id: accesskit::TreeId::ROOT, focus: NodeId(1) },
                scrolls: vec![],
                full: false,
                runs: HashMap::new(),
            });
        }
        assert!(!watching());
        assert!(h.state.lock().runs.is_empty());
    }
}

#[cfg(test)]
#[test]
fn set_value_rejects_missing_payload() {
    let request = ActionRequest {
        action: accesskit::Action::SetValue,
        target_tree: accesskit::TreeId::ROOT,
        target_node: NodeId(1),
        data: None,
    };
    assert!(encode_action(&request).is_none());
}
