//! The Rust half of the semantic tree: TS's semantic core (`packages/lapis/src/a11y/`) sends at most one batch per frame of
//! **changed** semantic records (role, name, state, actions, children); geometry is added here (layout boxes without scroll, translation transforms of scroll containers,
//! device scale on the root), an AccessKit `TreeUpdate` is assembled and handed to the compositor-side adapter host (`crate::a11y`).
//!
//! - **Node ids** are allocated increasingly per session; the reverse map and TreeUpdate go to the platform together over the reachable set.
//! - **Consistency**: AccessKit panics on an inconsistent update (a child id neither in the tree nor in the update, an update node that cannot be attached). A copy of "what the adapter
//!   has" is kept: each assembly computes the set reachable from the root through recorded children, sends only reachable nodes and keeps only reachable children; a reachable node never sent is always in the update.
//! - **Updates**: a node (geometry included) is sent only when it differs from the last one sent; no record change, clean layout, no scroll and same focus gives no update.
//! - Thread: the UI worker (T1). Geometry reads only final layout and the presented snapshot's scroll (same source as `hit_test.rs`), never in measure callbacks.
use super::tree::{Ui, K_TEXT, POS_FIXED};
use accesskit::{
    Action, Affine, AriaCurrent, HasPopup, Invalid, Node, NodeId, Orientation, Rect, Role, Toggled, TreeId, TreeInfo, TreeUpdate, Vec2,
};
use std::collections::{HashMap, HashSet};

// ───────── Record encoding: rows of `SemanticsKind`, read in `segments/semantics.rs` ─────────

/// Flag bits
pub const F_HIDDEN: u32 = 1;
pub const F_DISABLED: u32 = 2;
pub const F_FOCUSABLE: u32 = 4;
pub const F_MODAL: u32 = 8;
pub const F_REQUIRED: u32 = 16;
pub const F_INVALID: u32 = 32;
pub const F_READONLY: u32 = 64;
pub const F_BUSY: u32 = 128;
pub const F_MULTISELECTABLE: u32 = 256;
pub const F_MULTILINE: u32 = 512;
pub const F_HAS_SELECTED: u32 = 1024;
pub const F_SELECTED: u32 = 2048;
pub const F_HAS_EXPANDED: u32 = 4096;
pub const F_EXPANDED: u32 = 8192;

/// One semantic record sent by TS (semantics are computed once, in TS; this only translates).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Record {
    pub id: i64,
    pub role: Role,
    pub name: String,
    pub description: String,
    pub value: Option<String>,
    pub placeholder: Option<String>,
    pub flags: u32,
    pub checked: Option<Toggled>,
    pub pressed: Option<Toggled>,
    pub level: Option<usize>,
    pub posinset: Option<usize>,
    pub setsize: Option<usize>,
    pub value_now: Option<f64>,
    pub value_min: Option<f64>,
    pub value_max: Option<f64>,
    pub current: Option<AriaCurrent>,
    pub orientation: Option<Orientation>,
    pub has_popup: Option<HasPopup>,
    pub controls: Vec<i64>,
    pub described_by: Vec<i64>,
    pub details: Vec<i64>,
    pub error_message: Option<i64>,
    pub active_descendant: Option<i64>,
    pub key_shortcuts: Option<String>,
    pub role_description: Option<String>,
    pub author_id: Option<String>,
    pub actions: Vec<Action>,
    pub children: Vec<i64>,
}

/// Action code (index) → AccessKit `Action`; shared by the `Actions` bits of records and kind 22, in the order of `ACTION_CODES` in native-a11y.ts.
pub(crate) const ACTIONS: [Action; 18] = [
    Action::Click,
    Action::Focus,
    Action::Blur,
    Action::Expand,
    Action::Collapse,
    Action::Increment,
    Action::Decrement,
    Action::SetValue,
    Action::ScrollIntoView,
    Action::ScrollUp,
    Action::ScrollDown,
    Action::ScrollLeft,
    Action::ScrollRight,
    Action::SetScrollOffset,
    Action::ScrollToPoint,
    Action::ShowContextMenu,
    // a / b = selection anchor / focus (UTF-16, converted on the compositor side by the text line table)
    Action::SetTextSelection,
    // Replace the selected text (AT-SPI InsertText / DeleteText = set selection then replace; macOS sets AXSelectedText); the string goes by record number like SetValue
    Action::ReplaceSelectedText,
];

/// Action → action code of kind 22; unsupported ones (CustomAction etc.) are None.
pub fn action_code(action: Action) -> Option<u32> {
    ACTIONS.iter().position(|a| *a == action).map(|i| i as u32)
}

/// Roles of inputs with text ranges (caret, selection, glyph boxes).
pub fn is_text_entry(role: Role) -> bool {
    matches!(
        role,
        Role::TextInput | Role::MultilineTextInput | Role::PasswordInput | Role::EmailInput | Role::SearchInput | Role::NumberInput | Role::PhoneNumberInput | Role::UrlInput
    )
}

// ───────── Geometry ─────────

/// Presented state needed at assembly (on the UI worker given by the transport's presented snapshot, as in `hit_test.rs`).
pub trait Geometry {
    /// Presented scroll offset of a scroll container (points)
    fn scroll(&self, handle: i64) -> [f64; 2];
    fn viewport_height(&self, ui: &Ui, handle: i64) -> f64 { ui.node_box(handle)[3] }
    /// Painted top left of an anchored / sticky node (window coordinates, points; ancestors' scroll included); None when never painted
    fn presented(&self, handle: i64) -> Option<[f64; 2]>;
    /// What the values X and Y are bound to (0: none) were in the last frame.
    fn shift(&self, _by: [u32; 2]) -> [f64; 2] {
        [0.0; 2]
    }
    /// Edit field of an input (text geometry and selection): when present, text lines hang under the input (`semantics_text`)
    fn text(&self, _handle: i64) -> Option<super::semantics_text::FieldText> {
        None
    }
    /// `text(handle).key()` without a copy of the text.
    fn text_key(&self, handle: i64) -> Option<(u64, u64, u32, u32, usize)> {
        self.text(handle).map(|t| t.key())
    }
}

/// Without a compositor (unit tests, before stepping): scroll is 0 and anchoring follows layout.
pub struct NoGeometry;
impl Geometry for NoGeometry {
    fn scroll(&self, _: i64) -> [f64; 2] {
        [0.0; 2]
    }
    fn presented(&self, _: i64) -> Option<[f64; 2]> {
        None
    }
}

/// What a scroll container's correction on the compositor side needs: the last full node, its logical box without scroll, the full node handle.
#[derive(Clone, Debug)]
pub struct ScrollInfo {
    pub id: NodeId,
    pub handle: u64,
    pub logical: Rect,
    pub node: Node,
}

/// Result of one assembly: the update for the adapter host, plus the scroll containers involved.
pub struct Outgoing {
    pub targets: HashMap<NodeId, i64>,
    pub update: TreeUpdate,
    pub scrolls: Vec<ScrollInfo>,
    /// Full (with `TreeInfo`)
    pub full: bool,
    /// Text line tables of inputs (input `NodeId` → lines; used to convert a screen reader's `SetTextSelection`)
    pub runs: HashMap<NodeId, Vec<super::semantics_text::RunTable>>,
}

/// Scroll container node: bounds plus scroll, with a translation transform (which also applies to this node's bounds, so they cancel).
pub fn scrolled(node: &mut Node, logical: Rect, s: [f64; 2]) {
    node.set_bounds(Rect::new(logical.x0 + s[0], logical.y0 + s[1], logical.x1 + s[0], logical.y1 + s[1]));
    if s == [0.0; 2] {
        node.clear_transform();
    } else {
        node.set_transform(Affine::translate(Vec2::new(-s[0], -s[1])));
    }
    node.set_scroll_x(s[0]);
    node.set_scroll_y(s[1]);
}

// ───────── Assembly ─────────

/// Rust-side semantic state (UI worker; has content only after activation).
#[derive(Default)]
pub struct Semantics {
    records: HashMap<i64, Record>,
    // Only these roles can change independently of a semantic or layout delta.
    scroll_views: HashSet<i64>,
    text_fields: HashSet<i64>,
    root: i64,
    focus: i64,
    ids: HashMap<i64, NodeId>,
    next_id: u64,
    /// Nodes the adapter has now (the versions last sent)
    sent: HashMap<i64, Node>,
    /// The next assembly sends everything (activation, adapter rebuilt)
    full: bool,
    /// Records changed since the last assembly
    changed: bool,
    /// Focus and device scale last sent
    last_focus: Option<NodeId>,
    last_scale: f64,
    /// Offsets of scroll containers at the last assembly (no geometry recomputation if unmoved and layout clean)
    last_scrolls: HashMap<i64, ([f64; 2], f64)>,
    /// Input text lines: last key (layout number, text version, selection) and line nodes sent
    last_text: HashMap<i64, (u64, u64, u32, u32, usize)>,
    sent_runs: HashMap<NodeId, Node>,
    /// Where the compositor had what it places by itself, in the tree that was sent and at the last commit.
    placed: Places,
    seen: Places,
    /// When a change of these places was sent last (frame time).
    placed_at: f64,
}

/// Every node with a bound `translate`: its shift. Every node an anchor, a sticky edge or a dock places (true): its presented corner.
type Places = HashMap<(i64, bool), Option<[f64; 2]>>;

/// How often a screen reader hears of places while they change (ms): 4 times a second, and once more when they rest.
pub const MOVE_INTERVAL_MS: f64 = 250.0;

/// The window root has no reserved epoch against id collisions: the handle is the root element's own, same rule as other nodes.
impl Semantics {
    pub fn new() -> Self {
        Self { full: true, ..Default::default() }
    }
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }
    pub fn record(&self, id: i64) -> Option<&Record> {
        self.records.get(&id)
    }
    pub fn root(&self) -> i64 {
        self.root
    }
    /// The adapter (re)activated: the next assembly sends everything.
    pub fn force_full(&mut self) {
        self.full = true;
        self.changed = true;
    }
    fn note(&mut self, h: i64) {
        self.ids.entry(h).or_insert_with(|| {
            self.next_id = self.next_id.checked_add(1).expect("semantic IDs exhausted");
            NodeId(self.next_id)
        });
    }
    pub fn node_id(&self, h: i64) -> NodeId {
        self.ids[&h]
    }
    /// Take one batch: `full` replaces the whole table.
    pub fn apply(&mut self, full: bool, root: i64, focus: i64, removed: &[i64], records: Vec<Record>) {
        if full {
            self.records.clear();
            self.scroll_views.clear();
            self.text_fields.clear();
            self.full = true;
        }
        self.root = root;
        self.focus = focus;
        for id in removed {
            self.records.remove(id);
            self.scroll_views.remove(id);
            self.text_fields.remove(id);
        }
        for r in records {
            self.note(r.id);
            if r.role == Role::ScrollView { self.scroll_views.insert(r.id); } else { self.scroll_views.remove(&r.id); }
            if is_text_entry(r.role) { self.text_fields.insert(r.id); } else { self.text_fields.remove(&r.id); }
            self.records.insert(r.id, r);
        }
        self.ids.retain(|h, _| self.records.contains_key(h));
        self.changed = true;
    }

    /// Frame end, before [`Self::assemble`]: has the compositor moved something since the tree was sent? The next assembly sends it,
    /// but not in every frame of an animation. True: it waits, and needs a frame to come.
    pub fn follow(&mut self, ui: &Ui, geo: &impl Geometry, now: f64) -> bool {
        let mut at = shifts(ui, geo);
        at.extend(self.placed.keys().filter(|&&(h, floating)| floating && ui.valid(h) && floats(ui, h)).map(|&k| (k, geo.presented(k.0))));
        let rests = at == self.seen;
        let moved = at != self.placed;
        self.seen = at;
        if !moved { return false; }
        if !rests && now - self.placed_at < MOVE_INTERVAL_MS { return true; }
        self.placed_at = now;
        self.changed = true;
        false
    }

    /// Set reachable from the root through recorded children (tree order).
    fn reachable(&self) -> (Vec<i64>, HashSet<i64>) {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut stack = vec![self.root];
        while let Some(id) = stack.pop() {
            let Some(r) = self.records.get(&id) else { continue };
            if seen.insert(id) {
                out.push(id);
                stack.extend(r.children.iter().rev());
            }
        }
        (out, seen)
    }

    /// Assemble the update at end of frame (after layout); None when there is nothing to send. `layout_dirty`: layout changed this frame (geometry must be recomputed).
    pub fn assemble(&mut self, ui: &Ui, geo: &impl Geometry, scale: f64, layout_dirty: bool) -> Option<Outgoing> {
        if self.records.is_empty() || !self.records.contains_key(&self.root) {
            return None;
        }
        let scale = if scale > 0.0 { scale } else { 1.0 };
        // A moved scroll offset also requires recomputing geometry.
        // every box whose offset the last assembly took into account, not only the scroll views
        let scrolls_moved = self.last_scrolls.iter().any(|(id, was)| {
            ui.valid(*id) && *was != (geo.scroll(*id), geo.viewport_height(ui, *id))
        });
        // A changed text geometry or selection of an input (arrows, typing) also reassembles; only the key is asked, so idle frames copy no text.
        let fields = || self.text_fields.iter().copied().filter(|id| ui.valid(*id));
        let keys: HashMap<i64, _> = fields().filter_map(|id| Some((id, geo.text_key(id)?))).collect();
        let text_moved = keys != self.last_text;
        // apply() marks every focus or tree change, so idle frames need no traversal.
        let geometry = self.full || self.changed || layout_dirty || scrolls_moved || scale != self.last_scale || text_moved;
        if !geometry { return None; }
        let texts: HashMap<i64, super::semantics_text::FieldText> = fields().filter_map(|id| Some((id, geo.text(id)?))).collect();
        let full = self.full;
        let (reach, in_tree) = self.reachable();
        let focus = self.node_id(if in_tree.contains(&self.focus) { self.focus } else { self.root });
        let mut nodes = Vec::new();
        let mut scrolls = Vec::new();
        let mut runs = HashMap::new();
        self.last_text = texts.iter().map(|(id, t)| (*id, t.key())).collect();
        let mut live_runs = HashSet::new();
        let mut g = Geo { ui, geo, sem: &self.records, memo: HashMap::new(), scrolled: HashSet::new(), placed: shifts(ui, geo) };
        let children = self.projected_children(ui, &reach, &in_tree);
        self.last_scrolls.clear();
        for id in &reach {
            let r = &self.records[id];
            let mut node = self.build(r, &in_tree);
            if let Some(kids) = children.get(id) {
                node.set_children(kids.clone());
            }
            if ui.valid(*id) {
                let slot = ui.index(*id);
                if ui.in_hidden_tree(slot) || ui.inline_clipped(slot) || (is_text_entry(r.role) && ui.invisible_at(slot)) {
                    node.set_hidden();
                }
                if ui.kind_of(slot) != K_TEXT && super::hit_test::overflow(ui.style(*id)) != 0 {
                    node.set_clips_children();
                }
                if *id == self.root {
                    let b = ui.node_box(*id);
                    node.set_bounds(Rect::new(0.0, 0.0, b[2], b[3]));
                    node.set_transform(Affine::scale(scale));
                } else if let Some(logical) = g.rect(*id) {
                    if r.role == Role::ScrollView {
                        let s = geo.scroll(*id);
                        self.last_scrolls.insert(*id, (s, geo.viewport_height(ui, *id)));
                        scrolled(&mut node, logical, s);
                        let b = ui.node_box(*id);
                        let ext = ui.extent(*id);
                        node.set_scroll_x_min(0.0);
                        node.set_scroll_y_min(0.0);
                        node.set_scroll_x_max((ext[0] - b[2]).max(0.0));
                        node.set_scroll_y_max((ext[1] - geo.viewport_height(ui, *id)).max(0.0));
                        node.set_clips_children();
                        scrolls.push(ScrollInfo {
                            id: self.node_id(*id),
                            handle: *id as u64,
                            logical,
                            node: node.clone(),
                        });
                    } else {
                        node.set_bounds(if is_text_entry(r.role) || r.flags & F_MODAL != 0 {
                            g.clip_to_layout(slot, logical)
                        } else { logical });
                    }
                }
            }
            if let Some(t) = texts.get(id) {
                if let Some(line) = t.geometry.paragraphs.first().and_then(|p| p.lines.first()) {
                    node.set_text_direction(match line.dir {
                        lapis_edit::geometry::Dir::Ltr => accesskit::TextDirection::LeftToRight,
                        lapis_edit::geometry::Dir::Rtl => accesskit::TextDirection::RightToLeft,
                    });
                }
                let owner = self.node_id(*id);
                // the geometry's frame is the display text's parent (the wrapper a single-line input scrolls by moving)
                let frame = if t.text_node != 0 && ui.valid(t.text_node) { ui.link(0, ui.index(t.text_node)) } else { 0 };
                let origin = if frame != 0 {
                    let p = g.pos(frame, 0);
                    (p[0], p[1])
                } else {
                    node.bounds().map_or((0.0, 0.0), |b| (b.x0, b.y0))
                };
                let (lines, tables) = super::semantics_text::runs(owner, origin, t);
                let mut kids = node.children().to_vec();
                kids.extend(lines.iter().map(|(rid, _)| *rid));
                node.set_children(kids);
                if let Some(sel) = super::semantics_text::selection(&tables, t) {
                    node.set_text_selection(sel);
                }
                for (rid, rn) in lines {
                    live_runs.insert(rid);
                    if full || self.sent_runs.get(&rid) != Some(&rn) {
                        self.sent_runs.insert(rid, rn.clone());
                        nodes.push((rid, rn));
                    }
                }
                runs.insert(owner, tables);
            }
            if full || self.sent.get(id) != Some(&node) {
                self.sent.insert(*id, node.clone());
                nodes.push((self.node_id(*id), node));
            }
        }
        for h in g.scrolled {
            self.last_scrolls.insert(h, (geo.scroll(h), geo.viewport_height(ui, h)));
        }
        self.placed = g.placed;
        self.sent.retain(|id, _| in_tree.contains(id));
        self.sent_runs.retain(|id, _| live_runs.contains(id));
        self.full = false;
        self.changed = false;
        self.last_scale = scale;
        if nodes.is_empty() && Some(focus) == self.last_focus && !full {
            return None;
        }
        self.last_focus = Some(focus);
        let mut info = TreeInfo::new(self.node_id(self.root));
        info.toolkit_name = Some("Lapis".into());
        Some(Outgoing {
            targets: reach.iter().map(|&h| (self.node_id(h), h)).collect(),
            update: TreeUpdate { nodes, tree: full.then_some(info), tree_id: TreeId::ROOT, focus },
            scrolls,
            full,
            runs,
        })
    }

    /// Record → AccessKit node (without geometry). Only reachable children and references are kept (filtering is left to AccessKit).
    fn build(&self, r: &Record, in_tree: &HashSet<i64>) -> Node {
        let mut n = Node::new(r.role);
        if r.role == Role::Label {
            // Static text: AccessKit's convention puts the text in value (label derives from value).
            n.set_value(r.value.clone().unwrap_or_default());
        } else {
            if !r.name.is_empty() {
                n.set_label(r.name.clone());
            }
            if let Some(v) = r.value.as_ref().filter(|_| r.role != Role::PasswordInput) {
                n.set_value(v.clone());
            }
        }
        if !r.description.is_empty() {
            n.set_description(r.description.clone());
        }
        if let Some(p) = r.placeholder.as_ref().filter(|p| !p.is_empty()) {
            n.set_placeholder(p.clone());
        }
        let f = r.flags;
        if f & F_HIDDEN != 0 {
            n.set_hidden();
        }
        if f & F_DISABLED != 0 {
            n.set_disabled();
        }
        if f & F_MODAL != 0 {
            n.set_modal();
        }
        if f & F_REQUIRED != 0 {
            n.set_required();
        }
        if f & F_INVALID != 0 {
            n.set_invalid(Invalid::True);
        }
        if f & F_READONLY != 0 {
            n.set_read_only();
        }
        if f & F_BUSY != 0 {
            n.set_busy();
        }
        if f & F_MULTISELECTABLE != 0 {
            n.set_multiselectable();
        }
        if f & F_HAS_SELECTED != 0 {
            n.set_selected(f & F_SELECTED != 0);
        }
        if f & F_HAS_EXPANDED != 0 {
            n.set_expanded(f & F_EXPANDED != 0);
        }
        if let Some(t) = r.checked.or(r.pressed) {
            n.set_toggled(t);
        }
        if let Some(v) = r.level {
            n.set_level(v);
        }
        if let Some(v) = r.posinset {
            n.set_position_in_set(v);
        }
        if let Some(v) = r.setsize {
            n.set_size_of_set(v);
        }
        if let Some(v) = r.value_now.filter(|_| r.role != Role::PasswordInput) {
            n.set_numeric_value(v);
        }
        if let Some(v) = r.value_min {
            n.set_min_numeric_value(v);
        }
        if let Some(v) = r.value_max {
            n.set_max_numeric_value(v);
        }
        if let Some(v) = r.current {
            n.set_aria_current(v);
        }
        if let Some(v) = r.orientation {
            n.set_orientation(v);
        }
        if let Some(v) = r.has_popup {
            n.set_has_popup(v);
        }
        let refs = |list: &[i64]| -> Vec<NodeId> { list.iter().filter(|i| in_tree.contains(i)).map(|i| self.node_id(*i)).collect() };
        if !r.controls.is_empty() {
            n.set_controls(refs(&r.controls));
        }
        if !r.described_by.is_empty() {
            n.set_described_by(refs(&r.described_by));
        }
        if !r.details.is_empty() {
            n.set_details(refs(&r.details));
        }
        if let Some(i) = r.error_message.filter(|i| in_tree.contains(i)) {
            n.set_error_message(self.node_id(i));
        }
        if let Some(i) = r.active_descendant.filter(|i| in_tree.contains(i)) {
            n.set_active_descendant(self.node_id(i));
        }
        if let Some(s) = &r.key_shortcuts {
            n.set_keyboard_shortcut(s.clone());
        }
        if let Some(s) = &r.role_description {
            n.set_role_description(s.clone());
        }
        if let Some(s) = &r.author_id {
            n.set_author_id(s.clone());
        }
        for a in &r.actions {
            n.add_action(*a);
        }
        n
    }

    // AccessKit inherits transforms and clips along parent links. A fixed box
    // starts a window-space subtree. Keep it outside scrolling groups, while
    // retaining the enclosing modal's ownership.
    fn projected_children(&self, ui: &Ui, reach: &[i64], live: &HashSet<i64>) -> HashMap<i64, Vec<NodeId>> {
        let mut children: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut scope = HashMap::new();
        let mut seen = HashSet::from([self.root]);
        for &id in reach {
            let record = &self.records[&id];
            let modal = if record.flags & F_MODAL != 0 { id } else { *scope.get(&id).unwrap_or(&self.root) };
            for &child in &record.children {
                if !live.contains(&child) || !seen.insert(child) { continue; }
                scope.insert(child, modal);
                let mut owner = id;
                if ui.valid(child) {
                    let mut slot = ui.index(child);
                    while slot != 0 && ui.handle_of(slot) != id {
                        if ui.kind_of(slot) != K_TEXT && ui.props_at(slot).position as u32 == POS_FIXED {
                            owner = modal;
                            break;
                        }
                        slot = ui.link(0, slot);
                    }
                }
                children.entry(owner).or_default().push(child);
            }
        }
        children.into_iter().map(|(id, mut list)| {
            // Preserve semantic reading order for ordinary siblings.
            if list.iter().any(|h| self.records[h].flags & F_MODAL != 0 || is_text_entry(self.records[h].role)) {
                list.sort_by_key(|&h| if ui.valid(h) { ui.paint_key(ui.index(h)) } else { -1 });
            }
            (id, list.into_iter().map(|h| self.node_id(h)).collect())
        }).collect()
    }
}

/// Geometry of one assembly (absolute positions recorded per slot).
struct Geo<'a, G: Geometry> {
    ui: &'a Ui,
    geo: &'a G,
    sem: &'a HashMap<i64, Record>,
    memo: HashMap<u32, [f64; 2]>,
    /// The containers whose scroll offset went into a position.
    scrolled: HashSet<i64>,
    /// What the positions were made of ([`Semantics::follow`]).
    placed: Places,
}

/// Something other than the flow and the bound values places the node: the frame says where.
fn floats(ui: &Ui, h: i64) -> bool {
    ui.anchor(h).handle != 0 || ui.style(h).position == 3 || ui.avoidance(ui.index(h)) == super::environment::Avoidance::Dock
}
fn shifts(ui: &Ui, geo: &impl Geometry) -> Places {
    ui.moves.iter().filter(|(_, m)| m.by != [0; 2]).map(|(&i, m)| ((ui.handle_of(i), false), Some(geo.shift(m.by)))).collect()
}

impl<G: Geometry> Geo<'_, G> {
    fn is_scroll_view(&self, h: i64) -> bool {
        self.sem.get(&h).is_some_and(|r| r.role == Role::ScrollView)
    }
    /// Sum of the scroll of ancestor semantic scroll containers (their transforms already shift descendants; presented positions include this scroll, so it is added back for logical coordinates).
    fn scroll_view_offsets(&self, mut i: u32) -> [f64; 2] {
        let mut s = [0.0; 2];
        i = self.ui.link(0, i);
        while i != 0 {
            let h = self.ui.handle_of(i);
            if self.is_scroll_view(h) {
                let o = self.geo.scroll(h);
                s[0] += o[0];
                s[1] += o[1];
            }
            i = self.ui.link(0, i);
        }
        s
    }
    /// Top left of slot i: root coordinates, excluding scroll of semantic scroll containers (expressed by transforms) but including scroll of other ones (overflow containers without ScrollView semantics).
    fn pos(&mut self, i: u32, depth: u32) -> [f64; 2] {
        if i == 0 {
            return [0.0; 2];
        }
        if let Some(p) = self.memo.get(&i) {
            return *p;
        }
        let ui = self.ui;
        let h = ui.handle_of(i);
        let own = [ui.box_at(i, 0), ui.box_at(i, 1)];
        let text = ui.kind_of(i) == K_TEXT;
        let floating = !text && floats(ui, h);
        let presented = if floating { self.geo.presented(h) } else { None };
        // The compositor's place has the node's own shift in it.
        let shift = if presented.is_none() { ui.moves(i).map(|m| self.geo.shift(m.by)) } else { None };
        if floating { self.placed.insert((h, true), presented); }
        let mut p = if let Some(p) = presented {
            let s = self.scroll_view_offsets(i);
            [p[0] + s[0], p[1] + s[1]]
        } else if !text && u32::from(ui.style(h).position) == POS_FIXED {
            own
        } else {
            let parent = ui.link(0, i);
            if parent == 0 || depth > 256 {
                own
            } else {
                let mut pp = self.pos(parent, depth + 1);
                let ph = ui.handle_of(parent);
                if super::hit_test::overflow(ui.style(ph)) != 0 && !self.is_scroll_view(ph) {
                    self.scrolled.insert(ph);
                    let s = self.geo.scroll(ph);
                    pp[0] -= s[0];
                    pp[1] -= s[1];
                }
                [pp[0] + own[0], pp[1] + own[1]]
            }
        };
        if let Some(s) = shift {
            p[0] += s[0];
            p[1] += s[1];
        }
        self.memo.insert(i, p);
        p
    }
    // Layout-only ancestors may have been flattened by the semantic tree.
    // Account for their clips here. Semantic scroll views clip on T0 so
    // compositor-only scrolling can bring a previously hidden field back.
    fn clip_to_layout(&mut self, mut slot: u32, mut bounds: Rect) -> Rect {
        let ui = self.ui;
        while slot != 0 && ui.props_at(slot).position as u32 != POS_FIXED {
            slot = ui.link(0, slot);
            if slot == 0 { break; }
            let h = ui.handle_of(slot);
            if !self.sem.contains_key(&h) && super::hit_test::overflow(ui.props_at(slot)) != 0 {
                if let Some(clip) = self.rect(h) { bounds = bounds.intersect(clip); }
            }
        }
        bounds
    }

    /// Logical box of a record (root coordinates, points). A text record (the first of a run of adjacent text nodes) takes the union of the run.
    fn rect(&mut self, h: i64) -> Option<Rect> {
        let i = self.ui.index(h);
        if i == 0 {
            return None;
        }
        let p = self.pos(i, 0);
        let mut r = Rect::new(p[0], p[1], p[0] + self.ui.box_at(i, 2), p[1] + self.geo.viewport_height(self.ui, h));
        if self.ui.kind_of(i) == K_TEXT {
            let mut j = self.ui.link(3, i);
            while j != 0 && self.ui.kind_of(j) == K_TEXT {
                let q = self.pos(j, 0);
                r = r.union(Rect::new(q[0], q[1], q[0] + self.ui.box_at(j, 2), q[1] + self.ui.box_at(j, 3)));
                j = self.ui.link(3, j);
            }
        }
        Some(r)
    }
}

// ───────── Headless copy and snapshots ─────────

/// Headless AccessKit copy (`accesskit_consumer::Tree`): apply the same `TreeUpdate`s and write a filtered snapshot, to compare with TS's.
#[derive(Default)]
pub struct Mirror {
    tree: Option<accesskit_consumer::Tree>,
}

impl Mirror {
    pub fn apply(&mut self, update: TreeUpdate) {
        use lapis_host::a11y::MirrorTree;
        self.tree.project(update);
    }
    pub fn is_empty(&self) -> bool {
        self.tree.is_none()
    }
    /// The tree a screen reader sees: hidden subtrees dropped, `GenericContainer` dropped with children lifted (as `common_filter` minus the clip rule), one line
    /// `Role "name" [states]` each; with `geometry`, screen boxes (device pixels, top-left origin).
    pub fn snapshot(&self, geometry: bool) -> String {
        let Some(t) = &self.tree else { return String::new() };
        let state = t.state();
        let mut out = String::new();
        fn filter(n: &accesskit_consumer::NodeRef) -> accesskit_consumer::FilterResult {
            use accesskit_consumer::FilterResult::*;
            if n.is_hidden() {
                ExcludeSubtree
            } else if n.role() == Role::GenericContainer || n.role() == Role::TextRun {
                ExcludeNode
            } else {
                Include
            }
        }
        fn walk(n: accesskit_consumer::NodeRef, depth: usize, geometry: bool, focus: Option<accesskit_consumer::NodeRef>, out: &mut String) {
            out.push_str(&"  ".repeat(depth));
            out.push_str("- ");
            out.push_str(&line(&n));
            if focus.as_ref().is_some_and(|f| f.id() == n.id()) {
                out.push_str(" [focused]");
            }
            if geometry {
                if let Some(b) = n.bounding_box() {
                    out.push_str(&format!(" @{},{} {}x{}", b.x0.round(), b.y0.round(), (b.x1 - b.x0).round(), (b.y1 - b.y0).round()));
                }
            }
            out.push('\n');
            for c in n.filtered_children(filter) {
                walk(c, depth + 1, geometry, focus, out);
            }
        }
        walk(state.root(), 0, geometry, state.focus(), &mut out);
        out
    }
}

/// One line of the snapshot (same format as platformLine in `packages/lapis/src/host/native/native-a11y.ts`).
pub fn line(n: &accesskit_consumer::NodeRef) -> String {
    let mut s = format!("{:?}", n.role());
    let name = if n.role() == Role::Label { n.value() } else { n.label() };
    if let Some(name) = name.filter(|s| !s.is_empty()) {
        s.push_str(&format!(" \"{}\"", name.replace('"', "\\\"")));
    }
    let mut states: Vec<String> = Vec::new();
    match n.toggled() {
        Some(Toggled::True) => states.push("on".into()),
        Some(Toggled::False) => states.push("off".into()),
        Some(Toggled::Mixed) => states.push("mixed".into()),
        None => {}
    }
    if n.is_selected() == Some(true) {
        states.push("selected".into());
    }
    match n.data().is_expanded() {
        Some(true) => states.push("expanded".into()),
        Some(false) => states.push("collapsed".into()),
        None => {}
    }
    if n.is_disabled() {
        states.push("disabled".into());
    }
    if n.role() != Role::Label {
        if let Some(v) = n.data().value().filter(|v| !v.is_empty()) {
            states.push(format!("value={v}"));
        }
    }
    if !states.is_empty() {
        s.push_str(&format!(" [{}]", states.join(", ")));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(id: i64, role: Role, name: &str, value: Option<&str>, flags: u32, actions: &[Action], children: &[i64]) -> Record {
        Record {
            id, role, name: name.into(), value: value.map(str::to_owned), flags, actions: actions.to_vec(), children: children.to_vec(),
            ..Default::default()
        }
    }

    #[test]
    fn action_codes() {
        assert_eq!(action_code(Action::SetValue), Some(7));
        assert_eq!(action_code(Action::SetTextSelection), Some(16));
        assert_eq!(action_code(Action::ReplaceSelectedText), Some(17));
        assert_eq!(action_code(Action::CustomAction), None);
    }

    /// A small tree: window → [button (child text), layout-only container → static text, scroll container → one line of text]
    struct Fixture {
        ui: Ui,
        root: i64,
        button: i64,
        layout: i64,
        label: i64,
        scroll: i64,
        item: i64,
    }

    fn fixture() -> Fixture {
        let mut ui: Ui = Ui::default();
        let root = ui.create_element(1);
        let button = ui.create_element(3);
        let btext = ui.create_text("保存".encode_utf16().collect::<Vec<u16>>());
        let layout = ui.create_element(1);
        let label = ui.create_text("已保存 0 次".encode_utf16().collect::<Vec<u16>>());
        let scroll = ui.create_element(1);
        let item = ui.create_text("滚动内容".encode_utf16().collect::<Vec<u16>>());
        ui.insert(root, button, 0);
        ui.insert(button, btext, 0);
        ui.insert(root, layout, 0);
        ui.insert(layout, label, 0);
        ui.insert(root, scroll, 0);
        ui.insert(scroll, item, 0);
        // Positions: button (20,20) 100×30, container (0,100), scroll container (0,200) 400×100
        for (h, x, y, w, hh) in [(button, 20.0, 20.0, 100.0, 30.0), (layout, 0.0, 100.0, 400.0, 40.0), (scroll, 0.0, 200.0, 400.0, 100.0)] {
            for (k, v) in [(2u32, x), (3, y), (0, w), (1, hh)] {
                ui.set_style_value(h, k, 1, v);
            }
            ui.set_style_value(h, 9, 1, 2.0); // position: absolute
        }
        ui.layout(root, 400.0, 300.0);
        Fixture { ui, root, button, layout, label, scroll, item }
    }

    #[test]
    fn idle_geometry_sources_follow_role_changes_and_removals() {
        let f = fixture();
        let mut s = Semantics::new();
        let mut rows = records(&f);
        for r in &mut rows { r.role = Role::Button; }
        s.apply(true, f.root, f.root, &[], rows);
        assert!(s.scroll_views.is_empty() && s.text_fields.is_empty());
        for role in [Role::TextInput, Role::ScrollView, Role::PasswordInput] {
            let mut row = records(&f).remove(1);
            row.role = role;
            s.apply(false, f.root, f.root, &[], vec![row]);
            assert_eq!(s.scroll_views.contains(&f.button), role == Role::ScrollView);
            assert_eq!(s.text_fields.contains(&f.button), role != Role::ScrollView);
        }
        s.apply(false, f.root, f.root, &[f.button], vec![]);
        assert!(s.scroll_views.is_empty() && s.text_fields.is_empty());
    }

    fn records(f: &Fixture) -> Vec<Record> {
        vec![
            rec(f.root, Role::Window, "", None, 0, &[], &[f.button, f.layout, f.scroll]),
            rec(f.button, Role::Button, "保存", None, F_FOCUSABLE, &[Action::Focus, Action::Click], &[]),
            rec(f.layout, Role::GenericContainer, "", None, 0, &[], &[f.label]),
            rec(f.label, Role::Label, "已保存 0 次", Some("已保存 0 次"), 0, &[], &[]),
            rec(f.scroll, Role::ScrollView, "", None, 0, &[Action::ScrollUp, Action::ScrollDown, Action::SetScrollOffset], &[f.item]),
            rec(f.item, Role::Label, "滚动内容", Some("滚动内容"), 0, &[Action::ScrollIntoView], &[]),
        ]
    }

    struct Scrolled(i64, [f64; 2]);
    impl Geometry for Scrolled {
        fn scroll(&self, h: i64) -> [f64; 2] {
            if h == self.0 { self.1 } else { [0.0; 2] }
        }
        fn presented(&self, _: i64) -> Option<[f64; 2]> {
            None
        }
    }

    #[test]
    fn fixed_field_escapes_scroll_but_ordinary_sibling_stays_clipped() {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let clip = ui.create_element(1);
        let fixed = ui.create_element(1);
        let ordinary = ui.create_element(1);
        ui.insert(root, clip, 0);
        ui.set_style_value(clip, 0, 1, 80.);
        ui.set_style_value(clip, 1, 1, 40.);
        ui.set_style_value(clip, 35, 1, 2.);
        for (h, position, x) in [(fixed, 4., 10.), (ordinary, 2., 50.)] {
            ui.insert(clip, h, 0);
            for (key, v) in [(9, position), (2, x), (3, 60.), (0, 20.), (1, 20.)] {
                ui.set_style_value(h, key, 1, v);
            }
        }
        ui.layout(root, 200., 200.);
        assert_eq!(ui.hit_test(root, 15., 65.), fixed);
        assert_eq!(ui.hit_test(root, 55., 65.), root);
        let mut s = Semantics::new();
        s.apply(true, root, root, &[], vec![
            rec(root, Role::Window, "", None, 0, &[], &[clip]),
            rec(clip, Role::ScrollView, "", None, 0, &[], &[fixed, ordinary]),
            rec(fixed, Role::TextInput, "Fixed", None, F_FOCUSABLE, &[Action::Focus], &[]),
            rec(ordinary, Role::TextInput, "Normal", None, F_FOCUSABLE, &[Action::Focus], &[]),
        ]);
        let out = s.assemble(&ui, &Scrolled(clip, [0., 5.]), 2., true).unwrap();
        let tree = accesskit_consumer::Tree::new(out.update, true);
        let st = tree.state();
        let f = st.node_by_tree_local_id(s.node_id(fixed), TreeId::ROOT).unwrap();
        assert_eq!(f.bounding_box().unwrap(), Rect::new(20., 120., 60., 160.));
        assert_eq!(f.parent().unwrap().locate().0, s.node_id(root));
        let n = st.node_by_tree_local_id(s.node_id(ordinary), TreeId::ROOT).unwrap();
        assert!(n.parent().unwrap().clips_children());
    }

    #[test]
    fn scrolling_a_box_that_only_clips_moves_what_is_inside() {
        let mut ui = Ui::default();
        let [root, clip, button] = [1, 1, 3].map(|k| ui.create_element(k));
        ui.insert(root, clip, 0);
        ui.insert(clip, button, 0);
        for (h, key, v) in [(clip, 1, 40.), (clip, 35, 2.), (button, 1, 100.)] {
            ui.set_style_value(h, key, 1, v);
        }
        ui.layout(root, 200., 200.);
        let mut s = Semantics::new();
        s.apply(true, root, root, &[], vec![
            rec(root, Role::Window, "", None, 0, &[], &[clip]),
            rec(clip, Role::GenericContainer, "", None, 0, &[], &[button]),
            rec(button, Role::Button, "go", None, F_FOCUSABLE, &[Action::Focus], &[]),
        ]);
        assert!(s.assemble(&ui, &Scrolled(clip, [0.; 2]), 1., true).is_some());
        assert!(s.assemble(&ui, &Scrolled(clip, [0.; 2]), 1., false).is_none());
        let moved = s.assemble(&ui, &Scrolled(clip, [0., 5.]), 1., false).expect("the offset changed");
        assert!(moved.update.nodes.iter().any(|(id, n)| *id == s.node_id(button) && n.bounds().unwrap().y0 == -5.));
    }

    #[test]
    fn assembles_a_full_tree_that_accesskit_accepts() {
        let f = fixture();
        let mut s = Semantics::new();
        s.apply(true, f.root, f.button, &[], records(&f));
        let out = s.assemble(&f.ui, &NoGeometry, 2.0, true).expect("full update");
        assert!(out.full);
        assert_eq!(out.update.nodes.len(), 6);
        assert_eq!(out.scrolls.len(), 1);
        let mut m = Mirror::default();
        m.apply(out.update);
        let snap = m.snapshot(true);
        // Device scale 2 on the window root: screen boxes are device pixels; the layout container is filtered and its text lifted; focus is on the button.
        assert_eq!(
            snap,
            "- Window @0,0 800x600\n  - Button \"保存\" [focused] @40,40 200x60\n  - Label \"已保存 0 次\" @0,200 800x48\n  - ScrollView @0,400 800x200\n    - Label \"滚动内容\" @0,400 800x48\n",
            "{snap}"
        );
    }

    /// An input (using the button's place here) with text lines and selection; a caret move alone reassembles and resends only the input.
    struct Typing(i64, u32);
    impl Geometry for Typing {
        fn scroll(&self, _: i64) -> [f64; 2] {
            [0.0; 2]
        }
        fn presented(&self, _: i64) -> Option<[f64; 2]> {
            None
        }
        fn text(&self, h: i64) -> Option<super::super::semantics_text::FieldText> {
            (h == self.0).then(|| super::super::semantics_text::tests::field(self.1, self.1))
        }
    }

    #[test]
    fn a_text_input_carries_its_lines_and_caret() {
        let f = fixture();
        let mut recs = records(&f);
        recs[1] = rec(f.button, Role::MultilineTextInput, "Note", Some("ab cd\nx"), F_FOCUSABLE, &[Action::Focus, Action::SetValue], &[]);
        let mut s = Semantics::new();
        s.apply(true, f.root, f.button, &[], recs);
        let out = s.assemble(&f.ui, &Typing(f.button, 2), 1.0, true).unwrap();
        let input = s.node_id(f.button);
        assert_eq!(out.runs[&input].len(), 3);
        let mut m = Mirror::default();
        m.apply(out.update);
        // the caret moves: only the input is sent again (its lines did not change)
        assert!(s.assemble(&f.ui, &Typing(f.button, 2), 1.0, false).is_none());
        let out = s.assemble(&f.ui, &Typing(f.button, 5), 1.0, false).expect("caret moved");
        assert_eq!(out.update.nodes.iter().map(|(id, _)| *id).collect::<Vec<_>>(), [input]);
        m.apply(out.update);
        let st = m.tree.as_ref().unwrap().state();
        let n = st.node_by_tree_local_id(input, TreeId::ROOT).unwrap();
        assert_eq!(n.document_range().text(), "ab cd\nx");
        assert_eq!(n.text_selection_focus().unwrap().to_global_usv_index(), 5);
        let b = n.document_range().bounding_boxes();
        assert_eq!(b.first().map(|r| (r.x0, r.y0)), Some((24.0, 22.0)), "the first line sits at the input's content box");
        s.apply(false, f.root, f.button, &[], vec![rec(f.root, Role::Window, "", None, 0, &[], &[])]);
        assert_eq!(s.assemble(&f.ui, &NoGeometry, 1., false).unwrap().update.focus, s.node_id(f.root));
    }

    /// A single-line input scrolls by moving its wrapper (`left: -scrollX`); the lines follow the wrapper.
    struct Wrapped(i64, i64);
    impl Geometry for Wrapped {
        fn scroll(&self, _: i64) -> [f64; 2] {
            [0.0; 2]
        }
        fn presented(&self, _: i64) -> Option<[f64; 2]> {
            None
        }
        fn text(&self, h: i64) -> Option<super::super::semantics_text::FieldText> {
            (h == self.0).then(|| super::super::semantics_text::FieldText { text_node: self.1, ..super::super::semantics_text::tests::field(1, 1) })
        }
    }

    #[test]
    fn a_scrolled_input_moves_its_glyph_boxes() {
        let mut f = fixture();
        let wrapper = f.ui.create_element(1);
        let shown = f.ui.create_text("ab cd".encode_utf16().collect::<Vec<u16>>());
        f.ui.insert(f.button, wrapper, 0);
        f.ui.insert(wrapper, shown, 0);
        f.ui.set_style_value(wrapper, 9, 1, 1.0); // position: relative
        f.ui.set_style_value(wrapper, 2, 1, -30.0); // left: -scrollX
        f.ui.layout(f.root, 400.0, 300.0);
        let mut recs = records(&f);
        recs[1] = rec(f.button, Role::TextInput, "Name", Some("ab cd\nx"), F_FOCUSABLE, &[Action::Focus, Action::SetValue], &[]);
        let mut s = Semantics::new();
        s.apply(true, f.root, f.button, &[], recs);
        let out = s.assemble(&f.ui, &Wrapped(f.button, shown), 1.0, true).unwrap();
        let input = s.node_id(f.button);
        let m = accesskit_consumer::Tree::new(out.update, true);
        let st = m.state();
        let n = st.node_by_tree_local_id(input, TreeId::ROOT).unwrap();
        let b = n.document_range().bounding_boxes();
        // x: input 20 + content 4 + wrapper -30; y: the wrapper is appended after the button's own text line (20 + 2 + 24)
        assert_eq!(b.first().map(|r| (r.x0, r.y0)), Some((-6.0, 46.0)), "the lines take the wrapper's origin");
        // the input itself keeps its box
        assert_eq!(n.bounding_box().map(|r| r.x0), Some(20.0));
    }

    #[test]
    fn scroll_offset_is_a_transform_on_the_container() {
        let f = fixture();
        let mut s = Semantics::new();
        s.apply(true, f.root, f.root, &[], records(&f));
        let first = s.assemble(&f.ui, &NoGeometry, 1.0, true).unwrap();
        let mut m = Mirror::default();
        m.apply(first.update);
        let before = m.snapshot(true);
        // Scroll 50: only the scroll container node is resent; its child's screen box moves up 50, its own box does not.
        let out = s.assemble(&f.ui, &Scrolled(f.scroll, [0.0, 50.0]), 1.0, false).expect("scroll moved");
        assert_eq!(out.update.nodes.len(), 1);
        assert_eq!(out.update.nodes[0].0, s.node_id(f.scroll));
        m.apply(out.update);
        let after = m.snapshot(true);
        let line = |snap: &str, what: &str| snap.lines().find(|l| l.contains(what)).unwrap().to_owned();
        assert_eq!(line(&before, "ScrollView"), line(&after, "ScrollView"));
        let y = |l: String| -> i32 { l.split('@').nth(1).unwrap().split(',').nth(1).unwrap().split(' ').next().unwrap().parse().unwrap() };
        assert_eq!(y(line(&before, "滚动内容")) - y(line(&after, "滚动内容")), 50);
        // Nothing changed: no update
        assert!(s.assemble(&f.ui, &Scrolled(f.scroll, [0.0, 50.0]), 1.0, false).is_none());
    }

    #[test]
    fn incremental_updates_only_send_what_changed() {
        let f = fixture();
        let mut s = Semantics::new();
        s.apply(true, f.root, f.root, &[], records(&f));
        let mut m = Mirror::default();
        m.apply(s.assemble(&f.ui, &NoGeometry, 1.0, true).unwrap().update);
        // Text changed: only that record is sent.
        s.apply(false, f.root, f.root, &[], vec![rec(f.label, Role::Label, "已保存 1 次", Some("已保存 1 次"), 0, &[], &[])]);
        let out = s.assemble(&f.ui, &NoGeometry, 1.0, false).unwrap();
        assert!(!out.full && out.update.tree.is_none());
        assert_eq!(out.update.nodes.len(), 1);
        m.apply(out.update);
        assert!(m.snapshot(false).contains("Label \"已保存 1 次\""));
        // Focus alone changed: an empty update carrying only focus
        s.apply(false, f.root, f.button, &[], vec![]);
        let out = s.assemble(&f.ui, &NoGeometry, 1.0, false).unwrap();
        assert!(out.update.nodes.is_empty());
        assert_eq!(out.update.focus, s.node_id(f.button));
        m.apply(out.update);
        // Remove the layout container: the parent is resent and the subtree vanishes from the adapter.
        s.apply(false, f.root, f.button, &[f.layout, f.label], vec![rec(f.root, Role::Window, "", None, 0, &[], &[f.button, f.scroll])]);
        let out = s.assemble(&f.ui, &NoGeometry, 1.0, false).unwrap();
        m.apply(out.update);
        assert!(!m.snapshot(false).contains("已保存"));
    }

    #[test]
    fn unknown_children_are_never_sent() {
        let f = fixture();
        let mut s = Semantics::new();
        // The button's record has not arrived (or was removed): it is absent from the root's children and AccessKit does not panic.
        let mut recs = records(&f);
        recs.retain(|r| r.id != f.button);
        s.apply(true, f.root, f.button, &[], recs);
        let out = s.assemble(&f.ui, &NoGeometry, 1.0, true).unwrap();
        assert_eq!(out.update.focus, s.node_id(f.root));
        let mut m = Mirror::default();
        m.apply(out.update);
        assert!(!m.snapshot(false).contains("Button"));
        // Arrives later: the root is resent (children changed) with the button.
        s.apply(false, f.root, f.button, &[], vec![rec(f.button, Role::Button, "保存", None, F_FOCUSABLE, &[Action::Click], &[])]);
        let out = s.assemble(&f.ui, &NoGeometry, 1.0, false).unwrap();
        assert_eq!(out.update.nodes.len(), 2);
        m.apply(out.update);
        assert!(m.snapshot(false).contains("Button \"保存\" [focused]"));
    }

    #[test]
    fn node_ids_remain_distinct_when_slot_and_low_word_match() {
        let mut s = Semantics::new();
        let old = 16_777_223i64;
        let new = old + (1 << 32);
        s.note(old);
        s.note(new);
        let a = s.node_id(old);
        let b = s.node_id(new);
        assert_ne!(a, b);
        let targets: HashMap<_, _> = s.ids.iter().map(|(&h, &id)| (id, h)).collect();
        assert_eq!(targets[&a], old);
        assert_eq!(targets[&b], new);

    }
}

#[cfg(test)]
#[test]
fn password_snapshot_omits_secure_values() {
    let record = Record {
        id: 1, role: Role::PasswordInput, name: "Account password".into(), value: Some("secret".into()), value_now: Some(123456.0), ..Default::default()
    };
    let mut sem = Semantics::new();
    sem.apply(true, 1, 1, &[], vec![record]);
    let out = sem.assemble(&Ui::default(), &NoGeometry, 1.0, true).unwrap();
    let node = &out.update.nodes[0].1;
    assert_eq!(node.label(), Some("Account password"));
    assert_eq!(node.value(), None);
    assert_eq!(node.numeric_value(), None);
}
