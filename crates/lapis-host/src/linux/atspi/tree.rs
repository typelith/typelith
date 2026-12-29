//! The AccessKit tree as AT-SPI2 objects: an `accesskit_consumer::Tree` mirror (the same `TreeUpdate`s the macOS
//! adapter gets), the mapping of a node to AT-SPI roles, states, relations, actions, text and value, the
//! [`Objects`] implementation the connection's reader thread answers queries from, and the events a tree change
//! raises. Node objects live at `/org/a11y/atspi/accessible/<NodeId>`, the application at `…/root`; which nodes an
//! AT sees follows AccessKit's `common_filter` (hidden subtrees and generic containers are skipped).
use super::interfaces::{self as ifc, relation, role, state, STATE_NAMES};
use accesskit::{Action, ActionData, ActionRequest, NodeId, Orientation, Point, Rect, Role, Toggled, TreeId, TreeUpdate, Vec2};
use accesskit_consumer::{common_filter as filter, FilterResult, NodeRef, Tree, TreeChangeHandler};
use lith_dbus::server::{Interface, Method, MethodError, MethodResult, Objects, Property};
use lith_dbus::sig::Sig;
use lith_dbus::{Message, Value};
use std::collections::{BTreeMap, BTreeSet};
use parking_lot::{Mutex, MutexGuard};

pub const ROOT_PATH: &str = "/org/a11y/atspi/accessible/root";
const PREFIX: &str = "/org/a11y/atspi/accessible/";
pub const NULL_PATH: &str = "/org/a11y/atspi/null";
pub const TOOLKIT: &str = "Lapis";

/// What an object path names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Root,
    Node(NodeId),
}

impl Target {
    pub fn path(self) -> String {
        match self {
            Target::Root => ROOT_PATH.to_owned(),
            Target::Node(id) => format!("{PREFIX}{}", id.0),
        }
    }
    pub fn parse(path: &str) -> Option<Target> {
        if path == ROOT_PATH {
            return Some(Target::Root);
        }
        let rest = path.strip_prefix(PREFIX)?;
        // canonical decimal only, so one node has one path
        (!rest.is_empty() && !(rest.len() > 1 && rest.starts_with('0')) && rest.bytes().all(|b| b.is_ascii_digit()))
            .then(|| rest.parse().ok().map(|n| Target::Node(NodeId(n))))
            .flatten()
    }
}

/// An AT-SPI event signal: `(kind, detail1, detail2, any_data, {})` on `target`.
#[derive(Debug, Clone)]
pub struct Event {
    pub target: Target,
    pub interface: &'static Interface,
    pub member: &'static str,
    pub kind: String,
    pub detail1: i32,
    pub detail2: i32,
    pub data: Value,
}

impl Event {
    /// A `Cache` signal (`AddAccessible` / `RemoveAccessible`): its body is the item itself, on the cache object.
    pub fn is_cache(&self) -> bool {
        std::ptr::eq(self.interface, &ifc::CACHE_IFACE)
    }
    pub fn message(&self) -> lith_dbus::Result<Message> {
        if self.is_cache() {
            return lith_dbus::server::signal(ifc::CACHE_PATH, self.interface, self.member, std::slice::from_ref(&self.data));
        }
        lith_dbus::server::signal(
            &self.target.path(),
            self.interface,
            self.member,
            &[
                Value::Str(self.kind.clone()),
                Value::I32(self.detail1),
                Value::I32(self.detail2),
                Value::variant(self.data.clone()),
                Value::Dict(Sig::Str, Sig::Variant, vec![]),
            ],
        )
    }
}

pub(crate) type PopupAction = std::sync::Arc<dyn Fn(u32, bool) + Send + Sync>;
pub(crate) struct PopupTree {
    pub nodes: Vec<(NodeId, accesskit::Node)>,
    pub focus: NodeId,
    pub action: PopupAction,
}

/// The mirror and what the adapter knows about its place on the bus.
pub struct Model {
    popup: Option<PopupTree>,
    app_focus: Option<NodeId>,
    pub tree: Option<Tree>,
    /// Our unique name on the accessibility bus (object references carry it)
    pub bus_name: String,
    /// The registry's desktop object `Embed` returned: the application's parent
    pub parent: (String, String),
    /// Set by the registry through `Application.Id`
    pub app_id: i32,
    /// The window content's top-left in screen pixels (`COORD_SCREEN`); 0, 0 while unknown (Wayland never says)
    pub origin: (f64, f64),
    pub host_focused: bool,
}

impl Default for Model {
    fn default() -> Self {
        Model { popup: None, app_focus: None, tree: None, bus_name: String::new(), parent: (String::new(), NULL_PATH.to_owned()), app_id: 0, origin: (0.0, 0.0), host_focused: true }
    }
}

/// The null object reference (`("", /org/a11y/atspi/null)`).
pub fn null_reference() -> Value {
    reference("", NULL_PATH.to_owned())
}

fn reference(bus: &str, path: String) -> Value {
    Value::Struct(vec![Value::Str(bus.to_owned()), Value::Path(path)])
}

fn local(n: &NodeRef) -> NodeId {
    n.locate().0
}

// ───────── the mapping of one node ─────────

pub fn atspi_role(n: &NodeRef) -> u32 {
    use role::*;
    match n.role() {
        Role::Window => FRAME,
        Role::Label => LABEL,
        Role::Button | Role::DefaultButton => {
            if n.toggled().is_some() {
                TOGGLE_BUTTON
            } else {
                BUTTON
            }
        }
        Role::CheckBox => CHECK_BOX,
        Role::Switch | Role::DisclosureTriangle => TOGGLE_BUTTON,
        Role::RadioButton => RADIO_BUTTON,
        Role::Tab => PAGE_TAB,
        Role::TabList => PAGE_TAB_LIST,
        Role::TabPanel => SCROLL_PANE,
        Role::Dialog => DIALOG,
        Role::AlertDialog => ALERT,
        Role::Alert => NOTIFICATION,
        Role::Status => STATUS_BAR,
        Role::Log => LOG,
        Role::Timer => TIMER,
        Role::Marquee => MARQUEE,
        Role::Menu | Role::MenuListPopup => MENU,
        Role::MenuBar => MENU_BAR,
        Role::MenuItem | Role::MenuListOption => MENU_ITEM,
        Role::MenuItemCheckBox => CHECK_MENU_ITEM,
        Role::MenuItemRadio => RADIO_MENU_ITEM,
        Role::Splitter => SEPARATOR,
        Role::Tooltip => TOOL_TIP,
        Role::Toolbar => TOOL_BAR,
        Role::Heading => HEADING,
        Role::Link => LINK,
        Role::Image => IMAGE,
        Role::Canvas => CANVAS,
        Role::List => LIST,
        Role::ListItem | Role::ListBoxOption => LIST_ITEM,
        Role::ListBox => LIST_BOX,
        Role::ComboBox | Role::EditableComboBox => COMBO_BOX,
        Role::TextInput | Role::MultilineTextInput | Role::SearchInput | Role::EmailInput | Role::NumberInput | Role::PhoneNumberInput | Role::UrlInput => ENTRY,
        Role::DateInput | Role::DateTimeInput | Role::WeekInput | Role::MonthInput | Role::TimeInput => DATE_EDITOR,
        Role::PasswordInput => PASSWORD_TEXT,
        Role::SpinButton => SPIN_BUTTON,
        Role::Slider => SLIDER,
        Role::ProgressIndicator => PROGRESS_BAR,
        Role::Meter => LEVEL_BAR,
        Role::ScrollBar => SCROLL_BAR,
        Role::Tree => TREE,
        Role::TreeItem => TREE_ITEM,
        Role::TreeGrid => TREE_TABLE,
        Role::Grid | Role::Table | Role::ListGrid => TABLE,
        Role::GridCell | Role::Cell => TABLE_CELL,
        Role::Row => TABLE_ROW,
        Role::ColumnHeader => COLUMN_HEADER,
        Role::RowHeader => ROW_HEADER,
        Role::Navigation | Role::Main | Role::Banner | Role::Header | Role::ContentInfo | Role::Footer | Role::Complementary | Role::Search | Role::Region => LANDMARK,
        Role::Form => FORM,
        Role::Article => ARTICLE,
        Role::Note | Role::Comment => COMMENT,
        Role::Document => DOCUMENT_FRAME,
        Role::Application | Role::EmbeddedObject => EMBEDDED,
        Role::Paragraph => PARAGRAPH,
        Role::Blockquote => BLOCK_QUOTE,
        Role::Definition => DESCRIPTION_VALUE,
        Role::Term => DESCRIPTION_TERM,
        Role::Caption => CAPTION,
        Role::Mark => MARK,
        Role::Math => MATH,
        Role::ContentDeletion => CONTENT_DELETION,
        Role::ContentInsertion => CONTENT_INSERTION,
        Role::Code | Role::Strong | Role::Emphasis | Role::Time | Role::Abbr | Role::TextRun => STATIC,
        Role::Group | Role::RadioGroup | Role::RowGroup | Role::ScrollView | Role::Pane | Role::Figure | Role::Feed | Role::Details => PANEL,
        Role::GenericContainer | Role::Section => SECTION,
        _ => UNKNOWN,
    }
}

/// `GetRoleName`: at-spi2-core's English role names for the roles [`atspi_role`] produces.
pub fn role_name(r: u32) -> &'static str {
    use role::*;
    match r {
        ALERT => "alert",
        CANVAS => "canvas",
        CHECK_BOX => "check box",
        CHECK_MENU_ITEM => "check menu item",
        COLUMN_HEADER => "column header",
        COMBO_BOX => "combo box",
        DATE_EDITOR => "date editor",
        DIALOG => "dialog",
        FRAME => "frame",
        IMAGE => "image",
        LABEL => "label",
        LIST => "list",
        LIST_ITEM => "list item",
        MENU => "menu",
        MENU_BAR => "menu bar",
        MENU_ITEM => "menu item",
        PAGE_TAB => "page tab",
        PAGE_TAB_LIST => "page tab list",
        PANEL => "panel",
        PASSWORD_TEXT => "password text",
        PROGRESS_BAR => "progress bar",
        BUTTON => "push button",
        RADIO_BUTTON => "radio button",
        RADIO_MENU_ITEM => "radio menu item",
        ROW_HEADER => "row header",
        SCROLL_BAR => "scroll bar",
        SCROLL_PANE => "scroll pane",
        SEPARATOR => "separator",
        SLIDER => "slider",
        SPIN_BUTTON => "spin button",
        STATUS_BAR => "status bar",
        TABLE => "table",
        TABLE_CELL => "table cell",
        TOGGLE_BUTTON => "toggle button",
        TOOL_BAR => "tool bar",
        TOOL_TIP => "tool tip",
        TREE => "tree",
        TREE_TABLE => "tree table",
        WINDOW => "window",
        PARAGRAPH => "paragraph",
        APPLICATION => "application",
        EMBEDDED => "embedded",
        ENTRY => "entry",
        CAPTION => "caption",
        DOCUMENT_FRAME => "document frame",
        HEADING => "heading",
        SECTION => "section",
        FORM => "form",
        LINK => "link",
        TABLE_ROW => "table row",
        TREE_ITEM => "tree item",
        COMMENT => "comment",
        LIST_BOX => "list box",
        NOTIFICATION => "notification",
        LEVEL_BAR => "level bar",
        BLOCK_QUOTE => "block quote",
        DEFINITION => "definition",
        ARTICLE => "article",
        LANDMARK => "landmark",
        LOG => "log",
        MARQUEE => "marquee",
        MATH => "math",
        TIMER => "timer",
        STATIC => "static",
        DESCRIPTION_TERM => "description term",
        DESCRIPTION_VALUE => "description value",
        CONTENT_DELETION => "content deletion",
        CONTENT_INSERTION => "content insertion",
        MARK => "mark",
        _ => "unknown",
    }
}

/// The accessible name: a label's text is its value (AccessKit's convention), everything else its label.
pub fn name(n: &NodeRef) -> String {
    if n.label_comes_from_value() { n.value() } else { n.label() }.unwrap_or_default()
}

/// The state set as a 64-bit mask (bit `n` = `AtspiStateType` `n`).
pub fn states(n: &NodeRef, host_focused: bool) -> u64 {
    use state::*;
    let mut s = 0u64;
    let mut set = |b: u32| s |= 1 << b;
    if !n.is_disabled() {
        set(ENABLED);
        set(SENSITIVE);
    }
    if filter(n) == FilterResult::Include {
        set(VISIBLE);
        set(SHOWING);
    }
    if n.is_focusable(&filter) {
        set(FOCUSABLE);
    }
    if n.is_focused() {
        set(FOCUSED);
    }
    if host_focused && n.is_root() && n.role() == Role::Window {
        set(ACTIVE);
    }
    if let Some(t) = n.toggled() {
        if n.role() == Role::Button {
            if t == Toggled::True {
                set(PRESSED);
            }
        } else {
            set(CHECKABLE);
            match t {
                Toggled::True => set(CHECKED),
                Toggled::Mixed => set(INDETERMINATE),
                Toggled::False => {}
            }
        }
    }
    if let Some(sel) = n.is_selected() {
        set(SELECTABLE);
        if sel {
            set(SELECTED);
        }
    }
    if let Some(e) = n.data().is_expanded() {
        set(EXPANDABLE);
        set(if e { EXPANDED } else { COLLAPSED });
    }
    if n.is_text_input() {
        if n.is_read_only() {
            set(READ_ONLY);
        } else {
            set(EDITABLE);
        }
        set(if n.is_multiline() { MULTI_LINE } else { SINGLE_LINE });
    } else if n.is_read_only() && n.is_read_only_supported() {
        set(READ_ONLY);
    }
    if n.is_required() {
        set(REQUIRED);
    }
    if n.data().invalid().is_some() {
        set(INVALID_ENTRY);
    }
    if n.is_busy() {
        set(BUSY);
    }
    if n.is_modal() {
        set(MODAL);
    }
    if n.is_multiselectable() {
        set(MULTISELECTABLE);
    }
    if n.has_popup().is_some() {
        set(HAS_POPUP);
    }
    match n.orientation() {
        Some(Orientation::Horizontal) => set(HORIZONTAL),
        Some(Orientation::Vertical) => set(VERTICAL),
        None => {}
    }
    s
}

/// The `Action` interface's entries: (name, description, AccessKit action).
pub fn actions(n: &NodeRef) -> Vec<(&'static str, &'static str, Action)> {
    let mut out = Vec::new();
    if n.is_clickable(&filter) {
        out.push(("click", "Activates the element", Action::Click));
    }
    if n.supports_increment(&filter) {
        out.push(("increment", "Increases the value", Action::Increment));
    }
    if n.supports_decrement(&filter) {
        out.push(("decrement", "Decreases the value", Action::Decrement));
    }
    if n.data().is_expanded() == Some(false) && n.supports_action(Action::Expand, &filter) {
        out.push(("expand", "Expands the element", Action::Expand));
    }
    if n.data().is_expanded() == Some(true) && n.supports_action(Action::Collapse, &filter) {
        out.push(("collapse", "Collapses the element", Action::Collapse));
    }
    out
}

pub fn interfaces(n: &NodeRef) -> Vec<&'static Interface> {
    let mut out = vec![&ifc::ACCESSIBLE_IFACE, &ifc::COMPONENT_IFACE];
    if !actions(n).is_empty() {
        out.push(&ifc::ACTION_IFACE);
    }
    if super::text::has_text(n) {
        out.push(&ifc::TEXT_IFACE);
    }
    if super::text::editable(n) {
        out.push(&ifc::EDITABLE_TEXT_IFACE);
    }
    if super::selection::container(n) {
        out.push(&ifc::SELECTION_IFACE);
    }
    if n.numeric_value().is_some() {
        out.push(&ifc::VALUE_IFACE);
    }
    out
}

pub fn relations(n: &NodeRef) -> Vec<(u32, Vec<NodeId>)> {
    let ids = |it: &mut dyn Iterator<Item = NodeRef>| it.map(|x| local(&x)).collect::<Vec<_>>();
    let mut out = Vec::new();
    for (kind, list) in [
        (relation::LABELLED_BY, ids(&mut n.labelled_by())),
        (relation::CONTROLLER_FOR, ids(&mut n.controls())),
        (relation::DESCRIBED_BY, n.data().described_by().to_vec()),
        (relation::DETAILS, n.data().details().to_vec()),
    ] {
        if !list.is_empty() {
            out.push((kind, list));
        }
    }
    out
}

pub(super) fn substring(text: &str, start: i32, end: i32) -> String {
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len() as i32;
    let end = if end < 0 || end > len { len } else { end };
    let start = start.clamp(0, end);
    chars[start as usize..end as usize].iter().collect()
}

// ───────── tree changes → events ─────────

fn ev(target: Target, kind: &str, d1: i32, data: Value) -> Event {
    Event { target, interface: &ifc::EVENT_OBJECT, member: "StateChanged", kind: kind.to_owned(), detail1: d1, detail2: 0, data }
}

struct Changes<'m> {
    bus: &'m str,
    host_focused: bool,
    out: Vec<Event>,
    /// Nodes whose text a change may have touched (an input whose `TextRun` lines changed, a label): their text
    /// state before the update (`None`: the owner is new, so no text event)
    texts: BTreeMap<NodeId, Option<super::text::Snapshot>>,
}

impl Changes<'_> {
    fn parent_of(&self, n: &NodeRef) -> Option<(Target, i32)> {
        if n.is_root() {
            return Some((Target::Root, 0));
        }
        let p = n.filtered_parent(&filter)?;
        let index = p.filtered_children(filter).position(|c| c.id() == n.id()).map_or(-1, |i| i as i32);
        Some((Target::Node(local(&p)), index))
    }
    fn child_ref(&self, n: &NodeRef) -> Value {
        reference(self.bus, Target::Node(local(n)).path())
    }
    fn cache(&mut self, member: &'static str, data: Value) {
        self.out.push(Event { interface: &ifc::CACHE_IFACE, member, kind: String::new(), detail1: 0, detail2: 0, data, target: Target::Root });
    }
    /// Notes that `n` may change its text owner's text; `old` = `n` is from the tree before the update.
    fn touch_text(&mut self, n: &NodeRef, old: bool) {
        let Some(owner) = super::text::owner(n) else { return };
        let slot = self.texts.entry(local(&owner)).or_insert(None);
        if old && slot.is_none() {
            *slot = super::text::Snapshot::of(&owner);
        }
    }
}

impl TreeChangeHandler for Changes<'_> {
    fn node_added(&mut self, n: &NodeRef) {
        self.touch_text(n, false);
        if filter(n) != FilterResult::Include {
            return;
        }
        if let Some((parent, index)) = self.parent_of(n) {
            let child = self.child_ref(n);
            self.out.push(Event { member: "ChildrenChanged", kind: "add".into(), detail1: index, ..ev(parent, "", 0, child) });
        }
        let item = cache_item(self.bus, self.host_focused, n);
        self.cache("AddAccessible", item);
    }
    fn node_removed(&mut self, n: &NodeRef) {
        self.touch_text(n, true);
        if filter(n) != FilterResult::Include {
            return;
        }
        if let Some((parent, _)) = self.parent_of(n) {
            let child = self.child_ref(n);
            self.out.push(Event { member: "ChildrenChanged", kind: "remove".into(), detail1: -1, ..ev(parent, "", 0, child) });
        }
        let child = self.child_ref(n);
        self.cache("RemoveAccessible", child);
    }
    fn node_updated(&mut self, old: &NodeRef, new: &NodeRef) {
        self.touch_text(old, true);
        let t = Target::Node(local(new));
        let prop = |kind: &str, data: Value| Event { member: "PropertyChange", ..ev(t, kind, 0, data) };
        if name(old) != name(new) {
            self.out.push(prop("accessible-name", Value::Str(name(new))));
        }
        if old.description() != new.description() {
            self.out.push(prop("accessible-description", Value::Str(new.description().unwrap_or_default())));
        }
        if atspi_role(old) != atspi_role(new) {
            self.out.push(prop("accessible-role", Value::U32(atspi_role(new))));
        }
        if old.numeric_value() != new.numeric_value() {
            if let Some(v) = new.numeric_value() {
                self.out.push(prop("accessible-value", Value::F64(v)));
            }
        }
        if old.is_selected() != new.is_selected() {
            if let Some(p) = new.filtered_parent(&filter) {
                self.out.push(Event { member: "SelectionChanged", ..ev(Target::Node(local(&p)), "", 0, Value::I32(0)) });
            }
        }
        let (a, b) = (states(old, self.host_focused), states(new, self.host_focused));
        // focus moves are reported by focus_moved
        let changed = (a ^ b) & !(1 << state::FOCUSED);
        for (bit, name) in STATE_NAMES.iter().enumerate() {
            if changed & (1 << bit) != 0 {
                self.out.push(ev(t, name, i32::from(b & (1 << bit) != 0), Value::I32(0)));
            }
        }
    }
    fn focus_moved(&mut self, old: Option<&NodeRef>, new: Option<&NodeRef>) {
        if let Some(o) = old {
            self.out.push(ev(Target::Node(local(o)), "focused", 0, Value::I32(0)));
        }
        if let Some(n) = new {
            let t = Target::Node(local(n));
            self.out.push(ev(t, "focused", 1, Value::I32(0)));
            self.out.push(Event { interface: &ifc::EVENT_FOCUS, member: "Focus", ..ev(t, "", 0, Value::I32(0)) });
        }
    }
}

impl Model {
    pub fn reference(&self, t: Target) -> Value {
        reference(&self.bus_name, t.path())
    }

    fn node(&self, id: NodeId) -> Option<NodeRef<'_>> {
        self.tree.as_ref()?.state().node_by_tree_local_id(id, TreeId::ROOT)
    }

    /// Applies one update (a full tree replaces the mirror) and returns the events it raises.
    pub fn apply(&mut self, mut update: TreeUpdate) -> Vec<Event> {
        self.app_focus = Some(update.focus);
        if let Some(popup) = &self.popup {
            let root = update
                .tree
                .as_ref()
                .map(|t| t.root)
                .or_else(|| self.tree.as_ref().map(|t| local(&t.state().root())));
            if let Some((_, node)) = update.nodes.iter_mut().find(|(id, _)| Some(*id) == root) {
                node.push_child(popup.nodes[0].0);
                update.nodes.extend(popup.nodes.iter().cloned());
            }
            update.focus = popup.focus;
        }
        self.apply_visible(update)
    }

    /// Preserve application updates while the native popup owns focus.
    pub(crate) fn popup(&mut self, popup: Option<PopupTree>) -> Vec<Event> {
        let old = std::mem::replace(&mut self.popup, popup);
        let Some(t) = &self.tree else { return Vec::new() };
        let root = t.state().root();
        let mut node = root.data().clone();
        if let Some(old) = old {
            let children: Vec<_> = node
                .children()
                .iter()
                .copied()
                .filter(|id| *id != old.nodes[0].0)
                .collect();
            node.set_children(children);
        }
        let id = local(&root);
        self.apply(TreeUpdate {
            nodes: vec![(id, node)],
            tree: None,
            tree_id: TreeId::ROOT,
            focus: self.app_focus.unwrap_or(id),
        })
    }

    fn apply_visible(&mut self, update: TreeUpdate) -> Vec<Event> {
        let mut changes = Changes { bus: &self.bus_name, host_focused: self.host_focused, out: Vec::new(), texts: BTreeMap::new() };
        use crate::a11y::{MirrorTree, MirrorUpdate};
        match self.tree.apply_update(update, self.host_focused, &mut changes) {
            MirrorUpdate::Incremental(t) => {
                // text events once per owner, also when only its lines changed (the owner node itself did not)
                let state = t.state();
                for (id, before) in std::mem::take(&mut changes.texts) {
                    let (Some(before), Some(n)) = (before, state.node_by_tree_local_id(id, TreeId::ROOT)) else { continue };
                    let Some(after) = super::text::Snapshot::of(&n) else { continue };
                    for (member, kind, d1, d2, data) in before.changes(&after) {
                        changes.out.push(Event { member, kind: kind.into(), detail1: d1, detail2: d2, ..ev(Target::Node(id), "", 0, data) });
                    }
                }
            }
            MirrorUpdate::Replaced { old, current: tree } => {
                if let Some(old) = &old {
                    let root = old.state().root();
                    changes.out.push(Event { member: "ChildrenChanged", kind: "remove".into(), detail1: -1, ..ev(Target::Root, "", 0, changes.child_ref(&root)) });
                    for n in visible(root) {
                        let child = changes.child_ref(&n);
                        changes.cache("RemoveAccessible", child);
                    }
                }
                let state = tree.state();
                let root = state.root();
                changes.out.push(Event { member: "ChildrenChanged", kind: "add".into(), detail1: 0, ..ev(Target::Root, "", 0, changes.child_ref(&root)) });
                for n in visible(root) {
                    let item = cache_item(changes.bus, changes.host_focused, &n);
                    changes.cache("AddAccessible", item);
                }
                if let Some(f) = state.focus() {
                    changes.focus_moved(None, Some(&f));
                }
            }
            MirrorUpdate::NoRoot => {}
        }
        changes.out
    }

    /// The window gained or lost the keyboard focus.
    pub fn set_host_focused(&mut self, focused: bool) -> Vec<Event> {
        if self.host_focused == focused {
            return Vec::new();
        }
        self.host_focused = focused;
        let mut changes = Changes { bus: &self.bus_name, host_focused: focused, out: Vec::new(), texts: BTreeMap::new() };
        if let Some(t) = &mut self.tree {
            t.update_host_focus_state_and_process_changes(focused, &mut changes);
            let root = local(&t.state().root());
            changes.out.push(ev(Target::Node(root), "active", i32::from(focused), Value::I32(0)));
        }
        changes.out
    }

    fn children(&self, t: Target) -> Vec<NodeId> {
        match t {
            Target::Root => self.tree.iter().map(|tr| local(&tr.state().root())).collect(),
            Target::Node(id) => self.node(id).map(|n| n.filtered_children(filter).map(|c| local(&c)).collect()).unwrap_or_default(),
        }
    }

    fn parent(&self, n: &NodeRef) -> Value {
        parent_ref(&self.bus_name, n)
    }

    /// `n`'s box in `coord` space (device pixels; `COORD_SCREEN` adds the window origin).
    fn extents(&self, n: &NodeRef, coord: u32) -> Rect {
        n.bounding_box().unwrap_or_default() - self.zero(n, coord)
    }
    /// Where `coord` space has its zero for `n`, in window coordinates.
    pub(super) fn zero(&self, n: &NodeRef, coord: u32) -> Vec2 {
        match coord {
            ifc::COORD_SCREEN => Vec2::new(-self.origin.0, -self.origin.1),
            ifc::COORD_PARENT => n.filtered_parent(&filter).and_then(|p| p.bounding_box()).unwrap_or_default().origin().to_vec2(),
            _ => Vec2::ZERO,
        }
    }

    /// `Cache.GetItems`: every object an AT sees, `((so)(so)(so)iiassusau)` each (at-spi2-core 2.x).
    pub fn cache_items(&self) -> Value {
        let items = self.tree.iter().flat_map(|t| visible(t.state().root())).map(|n| cache_item(&self.bus_name, self.host_focused, &n)).collect();
        Value::Array(Sig::parse_single(ifc::CACHE_ITEM_SIG).expect("cache item signature"), items)
    }

    pub fn extents_of(&self, id: NodeId, coord: u32) -> Option<[i32; 4]> {
        self.node(id).map(|n| rect4(self.extents(&n, coord)))
    }

    /// The inverse of [`Self::extents`]: a point an AT gave for `n`.
    pub(super) fn to_window(&self, n: &NodeRef, x: i32, y: i32, coord: u32) -> Point {
        Point::new(x.into(), y.into()) + self.zero(n, coord)
    }
}

/// `n` and every node below it an AT sees, parents first.
fn visible(n: NodeRef<'_>) -> Vec<NodeRef<'_>> {
    fn walk<'a>(n: NodeRef<'a>, out: &mut Vec<NodeRef<'a>>) {
        out.push(n);
        for c in n.filtered_children(filter) {
            walk(c, out);
        }
    }
    let mut out = Vec::new();
    walk(n, &mut out);
    out
}

/// `n`'s parent reference: the application for the root, the null object for an orphan.
fn parent_ref(bus: &str, n: &NodeRef) -> Value {
    if n.is_root() {
        return reference(bus, Target::Root.path());
    }
    match n.filtered_parent(&filter) {
        Some(p) => reference(bus, Target::Node(local(&p)).path()),
        None => reference("", NULL_PATH.to_owned()),
    }
}

fn index_in_parent(n: &NodeRef) -> i32 {
    if n.is_root() {
        return 0;
    }
    n.filtered_parent(&filter).and_then(|p| p.filtered_children(filter).position(|c| c.id() == n.id())).map_or(-1, |i| i as i32)
}

/// One `Cache` item (`GetItems`, `AddAccessible`).
fn cache_item(bus: &str, host_focused: bool, n: &NodeRef) -> Value {
    Value::Struct(vec![
        reference(bus, Target::Node(local(n)).path()),
        reference(bus, Target::Root.path()),
        parent_ref(bus, n),
        Value::I32(index_in_parent(n)),
        Value::I32(n.filtered_children(filter).count() as i32),
        names(&interfaces(n)),
        Value::Str(name(n)),
        Value::U32(atspi_role(n)),
        Value::Str(n.description().unwrap_or_default()),
        state_words(states(n, host_focused)),
    ])
}

pub(super) fn rect4(r: Rect) -> [i32; 4] {
    [r.x0.round() as i32, r.y0.round() as i32, (r.x1 - r.x0).round() as i32, (r.y1 - r.y0).round() as i32]
}

/// Where actions go: the adapter hands them to the Lapis host (T0 queues them, kind 22).
pub type ActionSink = Box<dyn Fn(ActionRequest) + Send + Sync>;

/// The objects the a11y-bus connection exports.
pub struct Exported {
    pub model: Mutex<Model>,
    pub actions: ActionSink,
}

impl Exported {
    pub fn new(actions: ActionSink) -> Self {
        Exported { model: Mutex::new(Model::default()), actions }
    }
    pub fn lock(&self) -> MutexGuard<'_, Model> {
        self.model.lock()
    }
    pub(super) fn request(&self, id: NodeId, action: Action, data: Option<ActionData>) {
        let popup = self.lock().popup.as_ref().and_then(|p| {
            let NodeId(base) = p.nodes[0].0;
            p.nodes.iter().any(|(node, _)| *node == id).then(|| (p.action.clone(), (base - id.0) as u32))
        });
        if let Some((send, i)) = popup {
            if i > 0 && matches!(action, Action::Focus | Action::Click) {
                send(i, action == Action::Click);
            }
            return;
        }
        (self.actions)(ActionRequest { action, target_tree: TreeId::ROOT, target_node: id, data });
    }
}

fn defunct(path: &str) -> MethodError {
    MethodError::unknown_object(path)
}

fn b(v: bool) -> MethodResult {
    Ok(vec![Value::Bool(v)])
}

impl Objects for Exported {
    fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>> {
        if path == ifc::CACHE_PATH {
            return Some(vec![&ifc::CACHE_IFACE]);
        }
        match Target::parse(path)? {
            Target::Root => Some(vec![&ifc::ACCESSIBLE_IFACE, &ifc::APPLICATION_IFACE]),
            Target::Node(id) => self.lock().node(id).map(|n| interfaces(&n)),
        }
    }

    fn children(&self, path: &str) -> Vec<String> {
        if path == "/org/a11y/atspi/accessible" {
            let m = self.lock();
            let mut out = vec!["root".to_owned()];
            if let Some(t) = &m.tree {
                let mut ids = BTreeSet::new();
                fn walk(n: NodeRef, ids: &mut BTreeSet<u64>) {
                    ids.insert(n.locate().0 .0);
                    for c in n.children() {
                        walk(c, ids);
                    }
                }
                walk(t.state().root(), &mut ids);
                out.extend(ids.into_iter().map(|i| i.to_string()));
            }
            return out;
        }
        match path {
            "/" => vec!["org".to_owned()],
            "/org" => vec!["a11y".to_owned()],
            "/org/a11y" => vec!["atspi".to_owned()],
            "/org/a11y/atspi" => vec!["accessible".to_owned(), "cache".to_owned()],
            _ => Vec::new(),
        }
    }

    fn call(&self, path: &str, interface: &'static Interface, method: &'static Method, args: Vec<Value>, _call: &Message) -> MethodResult {
        if path == ifc::CACHE_PATH {
            return match method.name {
                "GetItems" => Ok(vec![self.lock().cache_items()]),
                _ => Err(MethodError::unknown_method(interface.name, method.name)),
            };
        }
        let target = Target::parse(path).ok_or_else(|| defunct(path))?;
        let m = self.lock();
        let arg_i = |k: usize| match args.get(k) {
            Some(Value::I32(v)) => *v,
            _ => 0,
        };
        let arg_u = |k: usize| match args.get(k) {
            Some(Value::U32(v)) => *v,
            _ => 0,
        };
        // the application object (Accessible + Application)
        let Target::Node(id) = target else {
            let kids = m.children(Target::Root);
            return match method.name {
                "GetChildAtIndex" => Ok(vec![kids.get(arg_i(0) as usize).map_or(reference("", NULL_PATH.into()), |id| m.reference(Target::Node(*id)))]),
                "GetChildren" => Ok(vec![Value::Array(Sig::Struct(vec![Sig::Str, Sig::Path]), kids.iter().map(|id| m.reference(Target::Node(*id))).collect())]),
                "GetIndexInParent" => Ok(vec![Value::I32(-1)]),
                "GetRelationSet" => Ok(vec![Value::Array(relation_sig(), vec![])]),
                "GetRole" => Ok(vec![Value::U32(role::APPLICATION)]),
                "GetRoleName" | "GetLocalizedRoleName" => Ok(vec![Value::str("application")]),
                "GetState" => Ok(vec![state_words(0)]),
                "GetAttributes" => Ok(vec![attrs(vec![("toolkit", TOOLKIT.into())])]),
                "GetApplication" => Ok(vec![m.reference(Target::Root)]),
                "GetInterfaces" => Ok(vec![names(&[&ifc::ACCESSIBLE_IFACE, &ifc::APPLICATION_IFACE])]),
                "GetLocale" => Ok(vec![Value::Str(locale())]),
                _ => Err(MethodError::unknown_method(interface.name, method.name)),
            };
        };
        let n = m.node(id).ok_or_else(|| defunct(path))?;
        match (interface.name, method.name) {
            (ifc::ACCESSIBLE, "GetChildAtIndex") => {
                let kids = m.children(target);
                Ok(vec![kids.get(arg_i(0).max(0) as usize).filter(|_| arg_i(0) >= 0).map_or(reference("", NULL_PATH.into()), |id| m.reference(Target::Node(*id)))])
            }
            (ifc::ACCESSIBLE, "GetChildren") => {
                Ok(vec![Value::Array(Sig::Struct(vec![Sig::Str, Sig::Path]), m.children(target).iter().map(|id| m.reference(Target::Node(*id))).collect())])
            }
            (ifc::ACCESSIBLE, "GetIndexInParent") => Ok(vec![Value::I32(index_in_parent(&n))]),
            (ifc::ACCESSIBLE, "GetRelationSet") => {
                let set = relations(&n)
                    .into_iter()
                    .map(|(kind, ids)| {
                        Value::Struct(vec![Value::U32(kind), Value::Array(Sig::Struct(vec![Sig::Str, Sig::Path]), ids.into_iter().map(|i| m.reference(Target::Node(i))).collect())])
                    })
                    .collect();
                Ok(vec![Value::Array(relation_sig(), set)])
            }
            (ifc::ACCESSIBLE, "GetRole") => Ok(vec![Value::U32(atspi_role(&n))]),
            (ifc::ACCESSIBLE, "GetRoleName" | "GetLocalizedRoleName") => Ok(vec![Value::str(role_name(atspi_role(&n)))]),
            (ifc::ACCESSIBLE, "GetState") => Ok(vec![state_words(states(&n, m.host_focused))]),
            (ifc::ACCESSIBLE, "GetAttributes") => {
                let mut a = Vec::new();
                if let Some(l) = n.level() {
                    a.push(("level", l.to_string()));
                }
                if let Some(p) = n.placeholder() {
                    a.push(("placeholder-text", p.to_owned()));
                }
                Ok(vec![attrs(a)])
            }
            (ifc::ACCESSIBLE, "GetApplication") => Ok(vec![m.reference(Target::Root)]),
            (ifc::ACCESSIBLE, "GetInterfaces") => Ok(vec![names(&interfaces(&n))]),

            (ifc::COMPONENT, "Contains") => {
                let p = m.to_window(&n, arg_i(0), arg_i(1), arg_u(2));
                b(n.bounding_box().is_some_and(|r| r.contains(p)))
            }
            (ifc::COMPONENT, "GetAccessibleAtPoint") => {
                let p = m.to_window(&n, arg_i(0), arg_i(1), arg_u(2));
                // node_at_point takes the point in the node's own coordinate space
                let local_p = n.transform().inverse() * p;
                let hit = n.node_at_point(local_p, &filter);
                Ok(vec![hit.map_or(reference("", NULL_PATH.into()), |h| m.reference(Target::Node(local(&h))))])
            }
            (ifc::COMPONENT, "GetExtents") => Ok(vec![Value::Struct(rect4(m.extents(&n, arg_u(0))).map(Value::I32).to_vec())]),
            (ifc::COMPONENT, "GetPosition") => {
                let r = rect4(m.extents(&n, arg_u(0)));
                Ok(vec![Value::I32(r[0]), Value::I32(r[1])])
            }
            (ifc::COMPONENT, "GetSize") => {
                let r = rect4(m.extents(&n, ifc::COORD_WINDOW));
                Ok(vec![Value::I32(r[2]), Value::I32(r[3])])
            }
            (ifc::COMPONENT, "GetLayer") => Ok(vec![Value::U32(if n.is_root() { 7 } else { 3 })]), // ATSPI_LAYER_WINDOW / _WIDGET
            (ifc::COMPONENT, "GetMDIZOrder") => Ok(vec![Value::I16(0)]),
            (ifc::COMPONENT, "GetAlpha") => Ok(vec![Value::F64(1.0)]),
            (ifc::COMPONENT, "GrabFocus") => {
                let ok = n.is_focusable(&filter);
                drop(m);
                if ok {
                    self.request(id, Action::Focus, None);
                }
                b(ok)
            }
            (ifc::COMPONENT, "ScrollTo") => {
                drop(m);
                self.request(id, Action::ScrollIntoView, None);
                b(true)
            }
            (ifc::COMPONENT, "ScrollToPoint") => {
                let p = m.to_window(&n, arg_i(1), arg_i(2), arg_u(0));
                drop(m);
                self.request(id, Action::ScrollToPoint, Some(ActionData::ScrollToPoint(p)));
                b(true)
            }
            (ifc::COMPONENT, "SetExtents" | "SetPosition" | "SetSize") => b(false),

            (ifc::ACTION, "GetActions") => {
                let list = actions(&n).into_iter().map(|(a, d, _)| Value::Struct(vec![Value::str(a), Value::str(d), Value::str("")])).collect();
                Ok(vec![Value::Array(Sig::Struct(vec![Sig::Str, Sig::Str, Sig::Str]), list)])
            }
            (ifc::ACTION, "GetName" | "GetLocalizedName" | "GetDescription" | "GetKeyBinding") => {
                let list = actions(&n);
                let e = usize::try_from(arg_i(0)).ok().and_then(|i| list.get(i));
                let s = match (method.name, e) {
                    (_, None) | ("GetKeyBinding", _) => "",
                    ("GetDescription", Some(e)) => e.1,
                    (_, Some(e)) => e.0,
                };
                Ok(vec![Value::str(s)])
            }
            (ifc::ACTION, "DoAction") => {
                let a = usize::try_from(arg_i(0)).ok().and_then(|i| actions(&n).get(i).map(|e| e.2));
                drop(m);
                match a {
                    Some(a) => {
                        self.request(id, a, None);
                        b(true)
                    }
                    None => b(false),
                }
            }

            (ifc::TEXT | ifc::EDITABLE_TEXT, _) => {
                let (r, reqs) = super::text::call(&m, id, &n, interface.name, method.name, &args);
                drop(m);
                for (action, data) in reqs {
                    self.request(id, action, data);
                }
                r
            }
            (ifc::SELECTION, _) => {
                let (r, reqs) = super::selection::call(&m, &n, method.name, &args);
                drop(m);
                for (target, action) in reqs {
                    self.request(target, action, None);
                }
                r
            }
            _ => Err(MethodError::unknown_method(interface.name, method.name)),
        }
    }

    fn get(&self, path: &str, interface: &'static Interface, property: &'static Property) -> Result<Value, MethodError> {
        let target = Target::parse(path).ok_or_else(|| defunct(path))?;
        let m = self.lock();
        let Target::Node(id) = target else {
            return Ok(match property.name {
                "Name" => Value::Str(std::env::args().next().and_then(|a| a.rsplit('/').next().map(str::to_owned)).unwrap_or_default()),
                "Parent" => reference(&m.parent.0, m.parent.1.clone()),
                "ChildCount" => Value::I32(m.children(Target::Root).len() as i32),
                "Locale" => Value::Str(locale()),
                "ToolkitName" => Value::str(TOOLKIT),
                "Version" => Value::str(env!("CARGO_PKG_VERSION")),
                "AtspiVersion" => Value::str("2.1"),
                "Id" => Value::I32(m.app_id),
                _ => Value::str(""), // Description, AccessibleId, HelpText
            });
        };
        let n = m.node(id).ok_or_else(|| defunct(path))?;
        Ok(match (interface.name, property.name) {
            (_, "Name") => Value::Str(name(&n)),
            (_, "Description") => Value::Str(n.description().unwrap_or_default()),
            (_, "Parent") => m.parent(&n),
            (_, "ChildCount") => Value::I32(m.children(target).len() as i32),
            (_, "Locale") => Value::Str(locale()),
            (_, "AccessibleId") => Value::Str(n.author_id().unwrap_or_default().to_owned()),
            (_, "HelpText") => Value::str(""),
            (_, "NActions") => Value::I32(actions(&n).len() as i32),
            (_, "CharacterCount") => Value::I32(super::text::text(&n).map_or(0, |t| t.chars().count() as i32)),
            (_, "CaretOffset") => Value::I32(super::text::caret(&n)),
            (_, "NSelectedChildren") => Value::I32(super::selection::selected(&n).len() as i32),
            (_, "MinimumValue") => Value::F64(n.min_numeric_value().unwrap_or(0.0)),
            (_, "MaximumValue") => Value::F64(n.max_numeric_value().unwrap_or(0.0)),
            (_, "MinimumIncrement") => Value::F64(n.numeric_value_step().unwrap_or(0.0)),
            (_, "CurrentValue") => Value::F64(n.numeric_value().unwrap_or(0.0)),
            (_, "Text") => Value::Str(n.value().unwrap_or_default()),
            _ => return Err(MethodError::unknown_property(interface.name, property.name)),
        })
    }

    fn set(&self, path: &str, interface: &'static Interface, property: &'static Property, value: Value) -> Result<(), MethodError> {
        match (Target::parse(path), property.name, value) {
            (Some(Target::Root), "Id", Value::I32(v)) => {
                self.lock().app_id = v;
                Ok(())
            }
            (Some(Target::Node(id)), "CurrentValue", Value::F64(v)) => {
                if self.lock().node(id).is_none() {
                    return Err(defunct(path));
                }
                self.request(id, Action::SetValue, Some(ActionData::NumericValue(v)));
                Ok(())
            }
            _ => Err(MethodError::read_only(interface.name, property.name)),
        }
    }
}

fn relation_sig() -> Sig {
    Sig::Struct(vec![Sig::U32, Sig::Array(Box::new(Sig::Struct(vec![Sig::Str, Sig::Path])))])
}

fn state_words(s: u64) -> Value {
    Value::Array(Sig::U32, vec![Value::U32(s as u32), Value::U32((s >> 32) as u32)])
}

pub(super) fn attrs(list: Vec<(&str, String)>) -> Value {
    Value::Dict(Sig::Str, Sig::Str, list.into_iter().map(|(k, v)| (Value::str(k), Value::Str(v))).collect())
}

fn names(list: &[&'static Interface]) -> Value {
    Value::Array(Sig::Str, list.iter().map(|i| Value::str(i.name)).collect())
}

/// The interface language as a POSIX locale (`zh_CN`), `C` when it is unknown.
fn locale() -> String {
    let tag = crate::language::current();
    if tag.is_empty() { "C".to_owned() } else { tag.replace('-', "_") }
}
