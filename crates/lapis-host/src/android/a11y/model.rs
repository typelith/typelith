//! The AccessKit tree as an Android `AccessibilityNodeProvider` sees it — an `accesskit_consumer::Tree`
//! mirror (the same `TreeUpdate`s the macOS / Linux adapters get), the mapping of a node to an
//! `AccessibilityNodeInfo` (as the compact `int[]` + `String[]` the firmware's `LapisAccessibility` turns into one),
//! of a provider action to an AccessKit `ActionRequest`, and of a tree change to `AccessibilityEvent` records.
//!
//! Conventions follow `accesskit_android`: the tree root is the host View itself (`HOST_VIEW_ID`), every other node
//! visible through AccessKit's `common_filter` gets a virtual view id on first sight (never reused); accessibility
//! focus and touch exploration (hover) live here, not in the UI. Offsets are UTF-16 (Android's), positions come from
//! the input's `TextRun` lines. Pure Rust: built and tested on the host.
#![forbid(unsafe_code)]

use accesskit::{Action, ActionData, ActionRequest, Live, NodeId, Point, Rect, Role, TextSelection, Toggled, TreeId, TreeUpdate};
use accesskit_consumer::{common_filter as filter, FilterResult, NodeRef, Tree, TreeChangeHandler};
use std::collections::{BTreeMap, HashMap};

/// `AccessibilityNodeProvider.HOST_VIEW_ID` (= `View.NO_ID`): the tree root is the host View.
pub const HOST_VIEW_ID: i32 = -1;
/// No node (a parent of the host View, an absent focus).
pub const NO_ID: i32 = i32::MIN;

/// `AccessibilityNodeInfo.ACTION_*` (the standard actions are bit masks).
pub mod action {
    pub const FOCUS: i32 = 0x1;
    pub const CLEAR_FOCUS: i32 = 0x2;
    pub const CLICK: i32 = 0x10;
    pub const ACCESSIBILITY_FOCUS: i32 = 0x40;
    pub const CLEAR_ACCESSIBILITY_FOCUS: i32 = 0x80;
    pub const NEXT_AT_MOVEMENT_GRANULARITY: i32 = 0x100;
    pub const PREVIOUS_AT_MOVEMENT_GRANULARITY: i32 = 0x200;
    pub const SCROLL_FORWARD: i32 = 0x1000;
    pub const SCROLL_BACKWARD: i32 = 0x2000;
    pub const SET_SELECTION: i32 = 0x20000;
    pub const EXPAND: i32 = 0x40000;
    pub const COLLAPSE: i32 = 0x80000;
    pub const SET_TEXT: i32 = 0x200000;
    /// `AccessibilityAction.ACTION_SHOW_ON_SCREEN`, a resource id and no bit.
    pub const SHOW_ON_SCREEN: i32 = 0x0102_0036;
}

/// `AccessibilityNodeInfo.MOVEMENT_GRANULARITY_*`.
pub mod granularity {
    pub const CHARACTER: i32 = 0x1;
    pub const WORD: i32 = 0x2;
    pub const LINE: i32 = 0x4;
}

/// `AccessibilityEvent.TYPE_*` and `CONTENT_CHANGE_TYPE_*`.
pub mod event {
    pub const VIEW_CLICKED: i32 = 0x1;
    pub const VIEW_FOCUSED: i32 = 0x8;
    pub const VIEW_TEXT_CHANGED: i32 = 0x10;
    pub const VIEW_HOVER_ENTER: i32 = 0x80;
    pub const VIEW_HOVER_EXIT: i32 = 0x100;
    pub const WINDOW_CONTENT_CHANGED: i32 = 0x800;
    pub const VIEW_TEXT_SELECTION_CHANGED: i32 = 0x2000;
    pub const ANNOUNCEMENT: i32 = 0x4000;
    pub const VIEW_ACCESSIBILITY_FOCUSED: i32 = 0x8000;
    pub const VIEW_ACCESSIBILITY_FOCUS_CLEARED: i32 = 0x10000;
    pub const VIEW_TEXT_TRAVERSED_AT_MOVEMENT_GRANULARITY: i32 = 0x20000;
    pub const CHANGE_SUBTREE: i32 = 0x1;
    pub const CHANGE_TEXT: i32 = 0x2;
    pub const CHANGE_CONTENT_DESCRIPTION: i32 = 0x4;
}

/// Boolean properties of a node (bits of `int[FLAGS]`; LapisAccessibility.java reads the same bits).
pub mod flag {
    pub const CHECKABLE: i32 = 1 << 0;
    pub const CHECKED: i32 = 1 << 1;
    pub const CLICKABLE: i32 = 1 << 2;
    pub const ENABLED: i32 = 1 << 3;
    pub const FOCUSABLE: i32 = 1 << 4;
    pub const FOCUSED: i32 = 1 << 5;
    pub const ACCESSIBILITY_FOCUSED: i32 = 1 << 6;
    pub const SELECTED: i32 = 1 << 7;
    pub const PASSWORD: i32 = 1 << 8;
    pub const EDITABLE: i32 = 1 << 9;
    pub const SCROLLABLE: i32 = 1 << 10;
    pub const MULTILINE: i32 = 1 << 11;
    pub const VISIBLE: i32 = 1 << 12;
    pub const HEADING: i32 = 1 << 13;
}

/// The `int[]` of a node (`LapisAccessibility.nativeNode`): fixed slots, then `CHILD_COUNT` child ids.
pub mod slot {
    pub const VERSION: usize = 0;
    pub const PARENT: usize = 1;
    pub const FLAGS: usize = 2;
    pub const ACTIONS: usize = 3;
    /// left, top, right, bottom in screen pixels
    pub const SCREEN: usize = 4;
    /// left, top, right, bottom relative to the parent node's box
    pub const IN_PARENT: usize = 8;
    /// UTF-16; -1 without a selection
    pub const SEL_START: usize = 12;
    pub const SEL_END: usize = 13;
    pub const INPUT_TYPE: usize = 14;
    /// `View.ACCESSIBILITY_LIVE_REGION_*`
    pub const LIVE: usize = 15;
    pub const GRANULARITIES: usize = 16;
    /// `RangeInfo.RANGE_TYPE_*` or -1; min / max / current as `Float.floatToIntBits`
    pub const RANGE_TYPE: usize = 17;
    pub const RANGE_MIN: usize = 18;
    pub const RANGE_MAX: usize = 19;
    pub const RANGE_CURRENT: usize = 20;
    /// rows of a list-like container (one column), or -1
    pub const COLLECTION_ROWS: usize = 21;
    /// the row of an item in its container, or -1
    pub const ITEM_INDEX: usize = 22;
    pub const CHILD_COUNT: usize = 23;
    pub const CHILDREN: usize = 24;
    pub const VERSION_1: i32 = 1;
}

/// The `String[]` of a node.
pub mod string {
    pub const CLASS: usize = 0;
    pub const TEXT: usize = 1;
    pub const CONTENT_DESCRIPTION: usize = 2;
    pub const HINT: usize = 3;
    pub const STATE: usize = 4;
    pub const PANE_TITLE: usize = 5;
    pub const TOOLTIP: usize = 6;
    pub const COUNT: usize = 7;
}

/// `InputType` bits of an editable node.
mod input {
    pub const TEXT: i32 = 0x1;
    pub const NUMBER: i32 = 0x2;
    pub const PHONE: i32 = 0x3;
    pub const URI: i32 = 0x10;
    pub const EMAIL: i32 = 0x20;
    pub const PASSWORD: i32 = 0x80;
    pub const MULTI_LINE: i32 = 0x20000;
}

/// One `AccessibilityNodeInfo`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NodeInfo {
    pub id: i32,
    /// `NO_ID` for the host View (its parent is the View's own)
    pub parent: i32,
    pub children: Vec<i32>,
    pub flags: i32,
    pub actions: i32,
    pub screen: [i32; 4],
    pub in_parent: [i32; 4],
    pub selection: Option<(i32, i32)>,
    pub input_type: i32,
    pub live: i32,
    pub granularities: i32,
    /// (type, min, max, current)
    pub range: Option<(i32, f32, f32, f32)>,
    pub collection_rows: i32,
    pub item_index: i32,
    pub class_name: &'static str,
    pub text: Option<String>,
    pub content_description: Option<String>,
    pub hint: Option<String>,
    pub state: Option<String>,
    pub pane_title: Option<String>,
    pub tooltip: Option<String>,
}

impl NodeInfo {
    pub fn ints(&self) -> Vec<i32> {
        let mut v = vec![0; slot::CHILDREN];
        v[slot::VERSION] = slot::VERSION_1;
        v[slot::PARENT] = self.parent;
        v[slot::FLAGS] = self.flags;
        v[slot::ACTIONS] = self.actions;
        v[slot::SCREEN..slot::SCREEN + 4].copy_from_slice(&self.screen);
        v[slot::IN_PARENT..slot::IN_PARENT + 4].copy_from_slice(&self.in_parent);
        let (a, b) = self.selection.unwrap_or((-1, -1));
        v[slot::SEL_START] = a;
        v[slot::SEL_END] = b;
        v[slot::INPUT_TYPE] = self.input_type;
        v[slot::LIVE] = self.live;
        v[slot::GRANULARITIES] = self.granularities;
        let (t, lo, hi, cur) = self.range.unwrap_or((-1, 0.0, 0.0, 0.0));
        v[slot::RANGE_TYPE] = t;
        v[slot::RANGE_MIN] = lo.to_bits() as i32;
        v[slot::RANGE_MAX] = hi.to_bits() as i32;
        v[slot::RANGE_CURRENT] = cur.to_bits() as i32;
        v[slot::COLLECTION_ROWS] = self.collection_rows;
        v[slot::ITEM_INDEX] = self.item_index;
        v[slot::CHILD_COUNT] = self.children.len() as i32;
        v.extend_from_slice(&self.children);
        v
    }
    pub fn strings(&self) -> [Option<String>; string::COUNT] {
        let mut s: [Option<String>; string::COUNT] = Default::default();
        s[string::CLASS] = Some(self.class_name.to_owned());
        s[string::TEXT] = self.text.clone();
        s[string::CONTENT_DESCRIPTION] = self.content_description.clone();
        s[string::HINT] = self.hint.clone();
        s[string::STATE] = self.state.clone();
        s[string::PANE_TITLE] = self.pane_title.clone();
        s[string::TOOLTIP] = self.tooltip.clone();
        s
    }
}

/// One `AccessibilityEvent` (`kind` = `TYPE_*`); what `i0`..`i3` mean depends on the type (see [`Event::ints`]).
#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub kind: i32,
    pub id: i32,
    pub i: [i32; 4],
    pub text: Option<String>,
    pub before: Option<String>,
    pub class_name: &'static str,
}

/// Ints per event in `LapisAccessibility.deliver(int[], String[])`: `[type, id, i0, i1, i2, i3, text, before, class]`,
/// the last three being indices into the string array (-1: none).
///
/// `WINDOW_CONTENT_CHANGED`: i0 = content change types. `VIEW_TEXT_CHANGED`: i0 = fromIndex, i1 = addedCount,
/// i2 = removedCount. `VIEW_TEXT_SELECTION_CHANGED`: i0 = fromIndex (selection start), i1 = toIndex, i2 = itemCount.
/// `VIEW_TEXT_TRAVERSED_AT_MOVEMENT_GRANULARITY`: i0 = fromIndex, i1 = toIndex, i2 = granularity, i3 = action.
pub const EVENT_STRIDE: usize = 9;

impl Event {
    fn new(kind: i32, id: i32, class_name: &'static str) -> Event {
        Event { kind, id, i: [0; 4], text: None, before: None, class_name }
    }
    /// Appends the events' ints and strings.
    pub fn encode(events: &[Event]) -> (Vec<i32>, Vec<String>) {
        let (mut ints, mut strings) = (Vec::with_capacity(events.len() * EVENT_STRIDE), Vec::new());
        let mut put = |s: &Option<String>| match s {
            Some(s) => {
                strings.push(s.clone());
                strings.len() as i32 - 1
            }
            None => -1,
        };
        for e in events {
            ints.extend_from_slice(&[e.kind, e.id, e.i[0], e.i[1], e.i[2], e.i[3]]);
            let t = put(&e.text);
            let b = put(&e.before);
            let c = put(&Some(e.class_name.to_owned()));
            ints.extend_from_slice(&[t, b, c]);
        }
        (ints, strings)
    }
}

/// What `performAction` leads to: whether it applies, the request for the UI (kind 22), events to send now.
#[derive(Debug, Default)]
pub struct Outcome {
    pub handled: bool,
    pub request: Option<ActionRequest>,
    pub events: Vec<Event>,
}

/// AccessKit node ids ⇄ virtual view ids.
#[derive(Default)]
struct Ids {
    to_virtual: HashMap<NodeId, i32>,
    to_node: HashMap<i32, NodeId>,
    root: Option<NodeId>,
    next: i32,
}

impl Ids {
    fn of(&mut self, id: NodeId) -> i32 {
        if Some(id) == self.root {
            return HOST_VIEW_ID;
        }
        if let Some(&v) = self.to_virtual.get(&id) {
            return v;
        }
        self.next = self.next.checked_add(1).unwrap_or(1);
        let v = self.next;
        self.to_virtual.insert(id, v);
        self.to_node.insert(v, id);
        v
    }
    fn node(&self, v: i32) -> Option<NodeId> {
        if v == HOST_VIEW_ID {
            return self.root;
        }
        self.to_node.get(&v).copied()
    }
    fn retain(&mut self, keep: impl Fn(NodeId) -> bool) {
        self.to_virtual.retain(|id, _| keep(*id));
        self.to_node.retain(|_, id| keep(*id));
    }
    fn forget(&mut self, id: NodeId) {
        if let Some(v) = self.to_virtual.remove(&id) {
            self.to_node.remove(&v);
        }
    }
}

fn local(n: &NodeRef) -> NodeId {
    n.locate().0
}

fn is_shown(n: &NodeRef) -> bool {
    n.is_root() || filter(n) == FilterResult::Include
}

// ───────── the mapping of one node ─────────

/// The widget class TalkBack announces for `n` (its role names come from these).
pub fn class_name(n: &NodeRef) -> &'static str {
    match n.role() {
        Role::Button | Role::DefaultButton if n.toggled().is_some() => "android.widget.ToggleButton",
        Role::Button | Role::DefaultButton | Role::DisclosureTriangle => "android.widget.Button",
        Role::CheckBox | Role::MenuItemCheckBox => "android.widget.CheckBox",
        Role::RadioButton | Role::MenuItemRadio => "android.widget.RadioButton",
        Role::Switch => "android.widget.Switch",
        Role::Image | Role::Canvas | Role::SvgRoot => "android.widget.ImageView",
        Role::Slider => "android.widget.SeekBar",
        Role::ProgressIndicator | Role::Meter => "android.widget.ProgressBar",
        Role::ComboBox | Role::EditableComboBox => "android.widget.Spinner",
        Role::List | Role::ListBox | Role::Tree | Role::Menu | Role::MenuListPopup => "android.widget.ListView",
        Role::Grid | Role::Table | Role::TreeGrid | Role::ListGrid => "android.widget.GridView",
        Role::TabList => "android.widget.TabWidget",
        Role::ScrollView => "android.widget.ScrollView",
        Role::RadioGroup => "android.widget.RadioGroup",
        Role::Label | Role::Paragraph | Role::Heading | Role::Link | Role::Status | Role::Alert => "android.widget.TextView",
        _ if n.is_text_input() => "android.widget.EditText",
        _ => "android.view.View",
    }
}

/// The text an editable / text-range node exposes (an input's document text from its runs, else its value).
pub fn node_text(n: &NodeRef) -> Option<String> {
    if n.supports_text_ranges() {
        Some(n.document_range().text())
    } else {
        n.value()
    }
}

fn utf16_len(s: &str) -> i32 {
    s.encode_utf16().count() as i32
}

/// The selection as (anchor, focus) UTF-16 offsets (an input with runs only).
pub fn selection(n: &NodeRef) -> Option<(i32, i32)> {
    if !n.supports_text_ranges() {
        return None;
    }
    let a = n.text_selection_anchor()?.to_global_utf16_index() as i32;
    let f = n.text_selection_focus()?.to_global_utf16_index() as i32;
    Some((a, f))
}

fn editable(n: &NodeRef) -> bool {
    n.is_text_input() && !n.is_read_only_or_disabled()
}

fn supports(n: &NodeRef, a: Action) -> bool {
    n.supports_action(a, &filter)
}

fn input_type(n: &NodeRef) -> i32 {
    if !n.is_text_input() {
        return 0;
    }
    let base = match n.role() {
        Role::PasswordInput => input::TEXT | input::PASSWORD,
        Role::NumberInput => input::NUMBER,
        Role::PhoneNumberInput => input::PHONE,
        Role::EmailInput => input::TEXT | input::EMAIL,
        Role::UrlInput => input::TEXT | input::URI,
        _ => input::TEXT,
    };
    if n.is_multiline() { base | input::MULTI_LINE } else { base }
}

fn rect4(r: Rect) -> [i32; 4] {
    [r.x0.round() as i32, r.y0.round() as i32, r.x1.round() as i32, r.y1.round() as i32]
}

fn list_like(role: Role) -> bool {
    matches!(role, Role::List | Role::ListBox | Role::Tree | Role::TabList | Role::RadioGroup | Role::Menu | Role::MenuListPopup)
}

/// The mirror, the id table and the provider-side state (accessibility focus, the hovered node).
#[derive(Default)]
pub struct Model {
    tree: Option<Tree>,
    ids: Ids,
    accessibility_focus: Option<i32>,
    hovered: Option<i32>,
}

impl Model {
    pub fn fields(&self, traits: Option<crate::text_edit::LithTextTraits>) -> crate::text_edit::fields::FieldTable {
        self.tree.as_ref().map(|t| crate::text_edit::fields::FieldTable::project(t, traits)).unwrap_or_default()
    }

    pub fn field_id(&self, id: i32) -> Option<NodeId> {
        self.node(id).filter(editable).map(|n| local(&n))
    }

    fn node(&self, v: i32) -> Option<NodeRef<'_>> {
        let id = self.ids.node(v)?;
        self.tree.as_ref()?.state().node_by_tree_local_id(id, TreeId::ROOT)
    }

    #[cfg(test)]
    pub fn known_ids(&self) -> usize {
        assert_eq!(self.ids.to_virtual.len(), self.ids.to_node.len());
        self.ids.to_virtual.len()
    }

    /// The virtual id of an AccessKit node (assigned on first sight; tests read it).
    pub fn virtual_id(&mut self, id: NodeId) -> i32 {
        self.ids.of(id)
    }

    /// `createAccessibilityNodeInfo(id)`: `origin` is the host View's top-left on the screen
    /// (`View.getLocationOnScreen`). `None` for an id that names no node (gone, or filtered out).
    pub fn node_info(&mut self, v: i32, origin: (i32, i32)) -> Option<NodeInfo> {
        let Model { tree, ids, accessibility_focus, .. } = self;
        let state = tree.as_ref()?.state();
        let n = state.node_by_tree_local_id(ids.node(v)?, TreeId::ROOT)?;
        if !is_shown(&n) {
            return None;
        }
        let parent_node = if n.is_root() { None } else { n.filtered_parent(&filter) };
        let parent = match &parent_node {
            None if n.is_root() => NO_ID,
            None => HOST_VIEW_ID,
            Some(p) => ids.of(local(p)),
        };
        let children: Vec<i32> = n.filtered_children(filter).map(|c| ids.of(local(&c))).collect();
        let bbox = n.bounding_box().unwrap_or_default();
        let pbox = parent_node.as_ref().and_then(|p| p.bounding_box()).unwrap_or_default();
        let (ox, oy) = (f64::from(origin.0), f64::from(origin.1));
        let screen = rect4(bbox + accesskit::Vec2::new(ox, oy));
        let in_parent = rect4(bbox - accesskit::Vec2::new(pbox.x0, pbox.y0));

        let focused = n.is_focused();
        let clickable = n.is_clickable(&filter);
        let focusable = n.is_focusable(&filter);
        let enabled = !n.is_disabled();
        let text_input = n.is_text_input();
        let mut flags = 0;
        let mut set = |on: bool, f: i32| {
            if on {
                flags |= f;
            }
        };
        set(n.toggled().is_some(), flag::CHECKABLE);
        set(n.toggled() == Some(Toggled::True), flag::CHECKED);
        set(clickable, flag::CLICKABLE);
        set(enabled, flag::ENABLED);
        set(focusable, flag::FOCUSABLE);
        set(focused, flag::FOCUSED);
        set(*accessibility_focus == Some(v), flag::ACCESSIBILITY_FOCUSED);
        set(n.is_selected() == Some(true), flag::SELECTED);
        set(n.is_password_input(), flag::PASSWORD);
        set(editable(&n), flag::EDITABLE);
        let scroll = [Action::ScrollDown, Action::ScrollUp, Action::ScrollLeft, Action::ScrollRight];
        set(scroll.iter().any(|&a| supports(&n, a)), flag::SCROLLABLE);
        set(n.is_multiline(), flag::MULTILINE);
        set(bbox.area() > 0.0 || n.is_root(), flag::VISIBLE);
        set(n.role() == Role::Heading, flag::HEADING);

        let text = node_text(&n);
        let ranges = n.supports_text_ranges() && text.as_ref().is_some_and(|t| !t.is_empty());
        let mut actions = if *accessibility_focus == Some(v) { action::CLEAR_ACCESSIBILITY_FOCUS } else { action::ACCESSIBILITY_FOCUS };
        let mut act = |on: bool, a: i32| {
            if on {
                actions |= a;
            }
        };
        act(clickable && enabled, action::CLICK);
        act(focusable && !focused && enabled, action::FOCUS);
        act(focused && supports(&n, Action::Blur), action::CLEAR_FOCUS);
        act(supports(&n, Action::ScrollDown) || supports(&n, Action::ScrollRight) || supports(&n, Action::Increment), action::SCROLL_FORWARD);
        act(supports(&n, Action::ScrollUp) || supports(&n, Action::ScrollLeft) || supports(&n, Action::Decrement), action::SCROLL_BACKWARD);
        act(editable(&n) && supports(&n, Action::SetValue), action::SET_TEXT);
        act(text_input && ranges && supports(&n, Action::SetTextSelection), action::SET_SELECTION);
        act(text_input && ranges && supports(&n, Action::SetTextSelection), action::NEXT_AT_MOVEMENT_GRANULARITY | action::PREVIOUS_AT_MOVEMENT_GRANULARITY);
        act(supports(&n, Action::Expand), action::EXPAND);
        act(supports(&n, Action::Collapse), action::COLLAPSE);
        let granularities = if actions & action::NEXT_AT_MOVEMENT_GRANULARITY != 0 { granularity::CHARACTER | granularity::WORD | granularity::LINE } else { 0 };

        let label = n.label().filter(|s| !s.is_empty());
        let role = n.role();
        let (mut text_s, mut description, mut hint, mut state_s) = (None, None, None, None);
        if text_input {
            text_s = text.clone().filter(|t| !t.is_empty());
            hint = label.clone().or_else(|| n.placeholder().map(str::to_owned));
        } else if matches!(role, Role::Image | Role::Canvas | Role::SvgRoot) {
            description = label.clone();
        } else if matches!(role, Role::Label | Role::Paragraph | Role::Heading | Role::Link | Role::Status | Role::Alert) {
            text_s = label.clone().or_else(|| n.value());
        } else {
            text_s = label.clone();
            // a combo box or slider says its value as its state; a range's number is RangeInfo
            state_s = n.value().filter(|v| !v.is_empty());
        }
        let range = n.numeric_value().map(|cur| {
            let lo = n.min_numeric_value().unwrap_or(0.0);
            let hi = n.max_numeric_value().unwrap_or(lo.max(cur));
            (1, lo as f32, hi as f32, cur as f32)
        });
        let live = match n.live() {
            Live::Polite => 1,
            Live::Assertive => 2,
            _ => 0,
        };
        let collection_rows = if list_like(role) { children.len() as i32 } else { -1 };
        let item_index = match &parent_node {
            Some(p) if list_like(p.role()) => n.position_in_set().map_or_else(
                || p.filtered_children(filter).position(|c| c.id() == n.id()).map_or(-1, |i| i as i32),
                |pos| pos as i32 - 1,
            ),
            _ => -1,
        };
        Some(NodeInfo {
            id: v,
            parent,
            children,
            flags,
            actions,
            screen,
            in_parent,
            selection: if text_input { selection(&n) } else { None },
            input_type: input_type(&n),
            live,
            granularities,
            range,
            collection_rows,
            item_index,
            class_name: class_name(&n),
            text: text_s,
            content_description: description,
            hint,
            state: state_s,
            pane_title: if matches!(role, Role::Dialog | Role::AlertDialog) { label } else { None },
            tooltip: n.description().filter(|d| !d.is_empty()),
        })
    }

    /// `findFocus(FOCUS_INPUT = 1 | FOCUS_ACCESSIBILITY = 2)`: the virtual id, or `NO_ID`.
    pub fn find_focus(&mut self, kind: i32) -> i32 {
        match kind {
            2 => self.accessibility_focus.unwrap_or(NO_ID),
            _ => {
                let Model { tree, ids, .. } = self;
                let Some(t) = tree.as_ref() else { return NO_ID };
                t.state().focus().map_or(NO_ID, |f| ids.of(local(&f)))
            }
        }
    }

    fn request(&self, v: i32, action: Action, data: Option<ActionData>) -> Option<ActionRequest> {
        let id = self.ids.node(v)?;
        Some(ActionRequest { action, target_tree: TreeId::ROOT, target_node: id, data })
    }

    /// `performAction(id, action, arguments)`: `a0` / `a1` carry the Bundle's ints (the selection start / end, or
    /// the movement granularity and extend-selection flag), `text` `ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE`.
    pub fn perform(&mut self, v: i32, act: i32, a0: i32, a1: i32, text: Option<String>) -> Outcome {
        let mut out = Outcome::default();
        let Some(n) = self.node(v).filter(is_shown) else { return out };
        let class = class_name(&n);
        let pick = |a: &[Action]| a.iter().copied().find(|&a| supports(&n, a));
        let simple: Option<Action> = match act {
            action::CLICK if n.is_clickable(&filter) && !n.is_disabled() => Some(Action::Click),
            action::FOCUS if n.is_focusable(&filter) => Some(Action::Focus),
            action::CLEAR_FOCUS => pick(&[Action::Blur]),
            action::SHOW_ON_SCREEN => Some(Action::ScrollIntoView),
            action::SCROLL_FORWARD => pick(&[Action::Increment, Action::ScrollDown, Action::ScrollRight]),
            action::SCROLL_BACKWARD => pick(&[Action::Decrement, Action::ScrollUp, Action::ScrollLeft]),
            action::EXPAND => pick(&[Action::Expand]),
            action::COLLAPSE => pick(&[Action::Collapse]),
            _ => None,
        };
        let mut data = None;
        let action = match act {
            action::ACCESSIBILITY_FOCUS => {
                if self.accessibility_focus != Some(v) {
                    if let Some(old) = self.accessibility_focus.replace(v) {
                        let oc = self.node(old).map_or("android.view.View", |o| class_name(&o));
                        out.events.push(Event::new(event::VIEW_ACCESSIBILITY_FOCUS_CLEARED, old, oc));
                    }
                    out.events.push(Event::new(event::VIEW_ACCESSIBILITY_FOCUSED, v, class));
                }
                out.handled = true;
                return out;
            }
            action::CLEAR_ACCESSIBILITY_FOCUS => {
                if self.accessibility_focus == Some(v) {
                    self.accessibility_focus = None;
                    out.events.push(Event::new(event::VIEW_ACCESSIBILITY_FOCUS_CLEARED, v, class));
                }
                out.handled = true;
                return out;
            }
            action::SET_TEXT if editable(&n) => {
                data = Some(ActionData::Value(text.unwrap_or_default().into()));
                Some(Action::SetValue)
            }
            action::SET_SELECTION if n.is_text_input() => {
                let sel = selection(&n).unwrap_or((0, 0));
                let (anchor, focus) = if a0 < 0 && a1 < 0 { (sel.1, sel.1) } else { (a0.max(0), a1.max(0)) };
                data = to_selection(&n, anchor, focus).map(ActionData::SetTextSelection);
                data.is_some().then_some(Action::SetTextSelection)
            }
            action::NEXT_AT_MOVEMENT_GRANULARITY | action::PREVIOUS_AT_MOVEMENT_GRANULARITY if n.is_text_input() => {
                let next = act == action::NEXT_AT_MOVEMENT_GRANULARITY;
                match traverse(&n, next, a0, a1 != 0) {
                    Some((sel, from, to, text)) => {
                        let mut e = Event::new(event::VIEW_TEXT_TRAVERSED_AT_MOVEMENT_GRANULARITY, v, class);
                        e.i = [from, to, a0, act];
                        e.text = Some(text);
                        out.events.push(e);
                        data = Some(ActionData::SetTextSelection(sel));
                        Some(Action::SetTextSelection)
                    }
                    None => None,
                }
            }
            _ => simple,
        };
        if let Some(a) = action {
            if a == Action::Click {
                out.events.push(Event::new(event::VIEW_CLICKED, v, class));
            }
            out.request = self.request(v, a, data);
            out.handled = out.request.is_some();
        }
        out
    }

    /// Touch exploration: a hover `action` (`MotionEvent.ACTION_HOVER_MOVE = 7`, `ENTER = 9`, `EXIT = 10`) at `x`, `y`
    /// in the host View's pixels. True when a node is under the pointer; the hover enter / exit events to send.
    pub fn hover(&mut self, action: i32, x: f32, y: f32) -> (bool, Vec<Event>) {
        let mut events = Vec::new();
        let target = if action == 10 {
            None
        } else {
            let Model { tree, ids, .. } = self;
            tree.as_ref().and_then(|t| {
                let root = t.state().root();
                let p = root.transform().inverse() * Point::new(f64::from(x), f64::from(y));
                root.node_at_point(p, &filter).map(|n| (ids.of(local(&n)), class_name(&n)))
            })
        };
        let now = target.map(|t| t.0);
        if now != self.hovered {
            if let Some(old) = self.hovered {
                let oc = self.node(old).map_or("android.view.View", |o| class_name(&o));
                events.push(Event::new(event::VIEW_HOVER_EXIT, old, oc));
            }
            if let Some((t, c)) = target {
                events.push(Event::new(event::VIEW_HOVER_ENTER, t, c));
            }
            self.hovered = now;
        }
        (target.is_some(), events)
    }

    /// An announcement (`TYPE_ANNOUNCEMENT` on the host View).
    pub fn announce(&self, text: &str) -> Event {
        let mut e = Event::new(event::ANNOUNCEMENT, HOST_VIEW_ID, "android.view.View");
        e.text = Some(text.to_owned());
        e
    }

    /// Applies one update (a full tree replaces the mirror) and returns the events it raises.
    pub fn apply(&mut self, update: TreeUpdate) -> Vec<Event> {
        let Model { tree, ids, .. } = self;
        let mut changes = Changes { ids, content: BTreeMap::new(), out: Vec::new() };
        use crate::a11y::{MirrorTree, MirrorUpdate};
        if let MirrorUpdate::Replaced { current, .. } = tree.apply_update(update, true, &mut changes) {
            changes.ids.root = Some(local(&current.state().root()));
            // Nodes that are still there keep their ids. The others are not reported one by one.
            changes.ids.retain(|id| current.state().node_by_tree_local_id(id, TreeId::ROOT).is_some_and(|n| !n.is_root()));
            changes.content.insert(HOST_VIEW_ID, event::CHANGE_SUBTREE);
            if let Some(f) = current.state().focus() {
                changes.focus_moved(None, Some(&f));
            }
        }
        let events = changes.finish();
        // TalkBack asks for the node it has the focus on: one that is gone or hidden has no info to give.
        let shown = |v: &i32| self.node(*v).as_ref().is_some_and(is_shown);
        let (focus, hovered) = (self.accessibility_focus.filter(shown), self.hovered.filter(shown));
        (self.accessibility_focus, self.hovered) = (focus, hovered);
        events
    }
}

/// UTF-16 `anchor` / `focus` of `n`'s text → a selection over its runs.
fn to_selection(n: &NodeRef, anchor: i32, focus: i32) -> Option<TextSelection> {
    let len = utf16_len(&node_text(n)?);
    let pos = |o: i32| n.text_position_from_global_utf16_index(o.clamp(0, len) as usize);
    let (lo, hi) = (pos(anchor.min(focus))?, pos(anchor.max(focus))?);
    let mut r = lo.to_degenerate_range();
    r.set_end(hi);
    let mut sel = r.to_text_selection();
    if focus < anchor {
        std::mem::swap(&mut sel.anchor, &mut sel.focus);
    }
    Some(sel)
}

/// One step of `NEXT` / `PREVIOUS_AT_MOVEMENT_GRANULARITY` from the caret: the new selection, the traversed
/// UTF-16 range and its text; `None` at the end of the text.
fn traverse(n: &NodeRef, next: bool, unit: i32, extend: bool) -> Option<(TextSelection, i32, i32, String)> {
    let doc = n.document_range();
    let caret = n.text_selection_focus().unwrap_or_else(|| if next { doc.start() } else { doc.end() });
    let anchor = n.text_selection_anchor().unwrap_or(caret);
    // the consumer's moves assume there is somewhere to go (they underflow at the document's ends)
    if (next && caret.is_document_end()) || (!next && caret.is_document_start()) {
        return None;
    }
    let moved = match (unit, next) {
        (granularity::CHARACTER, true) => caret.forward_to_character_end(),
        (granularity::CHARACTER, false) => caret.backward_to_character_start(),
        (granularity::WORD, true) => caret.forward_to_word_end(),
        (granularity::WORD, false) => caret.backward_to_word_start(),
        (granularity::LINE, true) => caret.forward_to_line_end(),
        (granularity::LINE, false) => caret.backward_to_line_start(),
        _ => return None,
    };
    let (from, to) = (caret.to_global_utf16_index() as i32, moved.to_global_utf16_index() as i32);
    if from == to {
        return None;
    }
    let mut r = if next { caret.to_degenerate_range() } else { moved.to_degenerate_range() };
    r.set_end(if next { moved } else { caret });
    let text = r.text();
    let mut sel = moved.to_degenerate_range().to_text_selection();
    if extend {
        sel.anchor = anchor.to_degenerate_range().to_text_selection().anchor;
    }
    Some((sel, from.min(to), from.max(to), text))
}

struct Changes<'m> {
    ids: &'m mut Ids,
    /// content change types per node, sent as one `WINDOW_CONTENT_CHANGED` each
    content: BTreeMap<i32, i32>,
    out: Vec<Event>,
}

/// More changed nodes than this in one update: one subtree change on the host View instead.
const MAX_CONTENT_EVENTS: usize = 16;

impl Changes<'_> {
    fn changed(&mut self, v: i32, types: i32) {
        *self.content.entry(v).or_insert(0) |= types;
    }
    fn parent_of(&mut self, n: &NodeRef) -> i32 {
        match n.filtered_parent(&filter) {
            Some(p) => self.ids.of(local(&p)),
            None => HOST_VIEW_ID,
        }
    }
    fn finish(self) -> Vec<Event> {
        let mut events = Vec::new();
        if self.content.len() > MAX_CONTENT_EVENTS {
            let mut e = Event::new(event::WINDOW_CONTENT_CHANGED, HOST_VIEW_ID, "android.view.View");
            e.i[0] = event::CHANGE_SUBTREE;
            events.push(e);
        } else {
            for (v, types) in self.content {
                let mut e = Event::new(event::WINDOW_CONTENT_CHANGED, v, "android.view.View");
                e.i[0] = types;
                events.push(e);
            }
        }
        events.extend(self.out);
        events
    }
}

impl TreeChangeHandler for Changes<'_> {
    fn node_added(&mut self, n: &NodeRef) {
        if filter(n) == FilterResult::Include {
            let p = self.parent_of(n);
            self.changed(p, event::CHANGE_SUBTREE);
        }
    }
    fn node_removed(&mut self, n: &NodeRef) {
        if filter(n) == FilterResult::Include && !n.is_root() {
            let p = self.parent_of(n);
            self.changed(p, event::CHANGE_SUBTREE);
        }
        self.ids.forget(local(n));
    }
    fn node_updated(&mut self, old: &NodeRef, new: &NodeRef) {
        if filter(new) != FilterResult::Include {
            return;
        }
        let v = self.ids.of(local(new));
        let class = class_name(new);
        let mut types = 0;
        if old.label() != new.label() || old.value() != new.value() {
            types |= event::CHANGE_TEXT;
        }
        if old.description() != new.description() {
            types |= event::CHANGE_CONTENT_DESCRIPTION;
        }
        let ids = |x: &NodeRef| x.filtered_children(filter).map(|c| c.id()).collect::<Vec<_>>();
        if ids(old) != ids(new) {
            types |= event::CHANGE_SUBTREE;
        }
        let other = old.toggled() != new.toggled()
            || old.is_selected() != new.is_selected()
            || old.numeric_value() != new.numeric_value()
            || old.is_disabled() != new.is_disabled()
            || old.bounding_box() != new.bounding_box()
            || old.role() != new.role();
        if types != 0 || other {
            self.changed(v, types);
        }
        if new.is_text_input() {
            let (a, b) = (node_text(old).unwrap_or_default(), node_text(new).unwrap_or_default());
            if a != b {
                let (x, y): (Vec<u16>, Vec<u16>) = (a.encode_utf16().collect(), b.encode_utf16().collect());
                if let Some((start, old_end, new_end)) = crate::acp::delta(&x, &y) {
                    let mut e = Event::new(event::VIEW_TEXT_CHANGED, v, class);
                    e.i = [start, new_end - start, old_end - start, 0];
                    e.text = Some(b.clone());
                    e.before = Some(a);
                    self.out.push(e);
                }
            }
            let (s0, s1) = (selection(old), selection(new));
            if s1.is_some() && s0 != s1 {
                let (anchor, focus) = s1.unwrap_or_default();
                let mut e = Event::new(event::VIEW_TEXT_SELECTION_CHANGED, v, class);
                e.i = [anchor.min(focus), anchor.max(focus), utf16_len(&b), 0];
                e.text = Some(b);
                self.out.push(e);
            }
        }
    }
    fn focus_moved(&mut self, _old: Option<&NodeRef>, new: Option<&NodeRef>) {
        if let Some(n) = new {
            let v = self.ids.of(local(n));
            self.out.push(Event::new(event::VIEW_FOCUSED, v, class_name(n)));
        }
    }
}
