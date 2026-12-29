//! VoiceOver consumes a Main-confined AccessKit tree. Build the complete
//! UIKit projection while borrowing the tree, then leave Rust before raising AX.
#[cfg(test)]
mod tests {
    use super::*;
    use accesskit::{Affine, Node, NodeId, TreeId, TreeInfo, Vec2};

    #[test]
    fn voiceover_snapshot_tracks_modal_focus_clipping_and_secure_edits() {
        let mut root = Node::new(Role::Window);
        root.set_transform(Affine::scale(3.0));
        root.set_bounds(Rect::new(0., 0., 100., 200.));
        root.set_children(vec![NodeId(2), NodeId(3)]);
        let mut back = Node::new(Role::Label);
        back.set_value("background");
        back.set_bounds(Rect::new(0., 0., 50., 10.));
        let mut sheet = Node::new(Role::Dialog);
        sheet.set_modal();
        sheet.set_clips_children();
        sheet.set_bounds(Rect::new(0., 20., 90., 90.));
        sheet.set_transform(Affine::translate(Vec2::new(0., -10.)));
        sheet.set_children(vec![NodeId(4)]);
        let mut password = Node::new(Role::PasswordInput);
        password.set_bounds(Rect::new(10., 10., 95., 40.));
        password.set_label("Password");
        password.set_value("secret");
        password.set_description("Sign in");
        password.add_action(Action::SetValue);
        let mut tree = Projection::default();
        let snapshot = tree.apply(TreeUpdate {
            tree: Some(TreeInfo::new(NodeId(1))),
            tree_id: TreeId::ROOT,
            focus: NodeId(4),
            nodes: vec![
                (NodeId(1), root),
                (NodeId(2), back),
                (NodeId(3), sheet.clone()),
                (NodeId(4), password),
            ],
        });
        assert!(snapshot.modal);
        assert_eq!(snapshot.focus, 4);
        assert_eq!(snapshot.rows.len(), 1);
        let field = &snapshot.rows[0];
        assert_eq!(field.label, "Password");
        assert_eq!(field.value, "");
        assert_eq!(field.hint, "Sign in");
        assert_eq!(field.bounds, Rect::new(10., 10., 90., 30.));
        assert!(field.actions & SET_VALUE != 0);
        sheet.set_hidden();
        let snapshot = tree.apply(TreeUpdate {
            tree: None,
            tree_id: TreeId::ROOT,
            focus: NodeId(2),
            nodes: vec![(NodeId(3), sheet)],
        });
        assert!(!snapshot.modal);
        assert_eq!(snapshot.focus, 2);
        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(snapshot.rows[0].label, "background");
        assert_eq!(snapshot.rows[0].traits, 16);
    }
}

use accesskit::{Action, Rect, Role, Toggled, TreeUpdate};
use accesskit_consumer::{NodeRef, Tree};

// Each entry corresponds to the action bit in ios_accessibility.m.
const ACTIONS: [Action; 13] = [
    Action::Click,
    Action::Focus,
    Action::Increment,
    Action::Decrement,
    Action::SetValue,
    Action::Expand,
    Action::Collapse,
    Action::ShowContextMenu,
    Action::ScrollUp,
    Action::ScrollDown,
    Action::ScrollLeft,
    Action::ScrollRight,
    Action::ScrollIntoView,
];
const SET_VALUE: u32 = 1 << 4;
struct Row {
    id: u64,
    label: String,
    value: String,
    hint: String,
    bounds: Rect,
    traits: u32,
    actions: u32,
}
#[derive(Default)]
struct Snapshot {
    rows: Vec<Row>,
    fields: crate::text_edit::fields::FieldTable,
    modal: bool,
    focus: u64,
}
#[derive(Default)]
struct Projection(Option<Tree>);
impl Projection {
    fn apply(&mut self, update: TreeUpdate) -> Snapshot {
        use super::MirrorTree;
        let Some(tree) = self.0.project(update) else {
            return Snapshot::default();
        };
        let state = tree.state();
        let root = state.root();
        // Semantics::assemble applies the uniform device scale at the root.
        // UIKit accessibilityFrameInContainerSpace is measured in points.
        let scale = root.transform().as_coeffs()[0];
        let mut out = Snapshot::default();
        if !(scale > 0.0 && scale.is_finite()) {
            return out;
        }
        let (modal, rows) = crate::text_edit::fields::visible(tree);
        out.modal = modal;
        out.fields = crate::text_edit::fields::FieldTable::from_rows(&rows, None);
        for field in &mut out.fields.0 {
            let b = field.bounds;
            field.bounds = Rect::new(b.x0 / scale, b.y0 / scale, b.x1 / scale, b.y1 / scale);
        }
        for (node, b) in rows {
            let bounds = Rect::new(b.x0 / scale, b.y0 / scale, b.x1 / scale, b.y1 / scale);
            if let Some(row) = Row::from_node(node, bounds) {
                if state.focus().is_some_and(|n| n.id() == node.id()) {
                    out.focus = row.id;
                }
                out.rows.push(row);
            }
        }
        out
    }
}
impl Row {
    fn from_node(n: NodeRef, bounds: Rect) -> Option<Self> {
        let mut traits = match n.role() {
            Role::Window | Role::GenericContainer | Role::TextRun => return None,
            Role::Button | Role::RadioButton | Role::Tab | Role::MenuItem => 1,
            Role::Link => 2,
            Role::Heading => 4,
            Role::Image => 8,
            Role::Label | Role::Paragraph => 16,
            Role::Slider | Role::SpinButton => 32,
            Role::Switch | Role::CheckBox => 64,
            Role::SearchInput => 128,
            _ => 0,
        };
        let mut actions = 0;
        for (bit, action) in ACTIONS.iter().enumerate() {
            if n.data().supports_action(*action) && !n.is_disabled() {
                actions |= 1 << bit;
            }
        }
        if n.is_read_only() {
            actions &= !SET_VALUE;
        }
        if n.is_disabled() {
            traits |= 256;
        }
        if n.is_selected() == Some(true) {
            traits |= 512;
        }
        let mut label = n
            .label()
            .or_else(|| n.placeholder().map(str::to_owned))
            .unwrap_or_default();
        let mut value = if n.is_password_input() {
            String::new()
        } else {
            n.value()
                .or_else(|| n.data().numeric_value().map(|v| v.to_string()))
                .unwrap_or_default()
        };
        if n.label_comes_from_value() && label.is_empty() {
            label = std::mem::take(&mut value);
        }
        if let Some(t) = n.toggled() {
            value = match t {
                Toggled::True => "1",
                Toggled::False => "0",
                Toggled::Mixed => "mixed",
            }
            .into();
        }
        if label.is_empty() && value.is_empty() && traits == 0 && actions == 0 {
            return None;
        }
        let (id, _) = n.locate();
        Some(Self {
            id: id.0,
            label,
            value,
            hint: n.description().unwrap_or_default(),
            bounds,
            traits,
            actions,
        })
    }
}

#[cfg(target_os = "ios")]
pub(super) use bridge::{apply, attached};

#[cfg(target_os = "ios")]
mod bridge {
    use super::*;
    use crate::a11y::{host, set_platform, AccessibilityPlatform, CallbackScope};
    use crate::session::current;
    use accesskit::{ActionData, ActionRequest, NodeId, TreeId};
    use std::{
        cell::RefCell,
        collections::HashMap,
        ffi::c_void,
        sync::{atomic::Ordering, Arc},
    };

    #[repr(C)]
    struct Text {
        bytes: *const u8,
        len: usize,
    }
    impl From<&str> for Text {
        fn from(s: &str) -> Self {
            Self {
                bytes: s.as_ptr(),
                len: s.len(),
            }
        }
    }
    #[repr(C)]
    struct Element {
        id: u64,
        label: Text,
        value: Text,
        hint: Text,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        traits: u32,
        actions: u32,
    }
    const _: () = assert!(std::mem::size_of::<Element>() == 96);
    extern "C" {
        fn lith_ios_ax_wake();
        fn lith_ios_ax_announce(view: *mut c_void, text: Text, assertive: bool);
        fn lith_ios_ax_publish(
            view: *mut c_void,
            rows: *const Element,
            count: usize,
            modal: bool,
            focus: u64,
        );
    }
    // The retained Objective-C adapter is returned to UIKit on replacement or detach.
    thread_local! {
        static ENDPOINTS: RefCell<HashMap<u64, (*mut c_void, Projection)>> = RefCell::default();
    }
    pub(in crate::a11y) fn attached() -> bool {
        ENDPOINTS.with_borrow(|e| e.contains_key(&current().id))
    }
    struct Platform;
    impl AccessibilityPlatform for Platform {
        fn wake(&self) {
            unsafe { lith_ios_ax_wake() }
        }
        fn announce(&self, text: &str, assertive: bool) {
            if let Some(view) = ENDPOINTS.with_borrow(|e| e.get(&current().id).map(|v| v.0)) {
                unsafe { lith_ios_ax_announce(view, text.into(), assertive) }
            }
        }
    }
    #[no_mangle]
    extern "C" fn lith_ios_ax_bind(version: u32, view: *mut c_void) -> *mut c_void {
        if version != 1 {
            return view;
        }
        let s = current();
        s.ax.active.store(false, Ordering::Release);
        s.edit.field_table.lock().0.clear();
        let old = ENDPOINTS.with_borrow_mut(|e| {
            let old = e.remove(&s.id);
            if !view.is_null() {
                e.insert(s.id, (view, Projection::default()));
            }
            old
        });
        set_platform(attached().then(|| Arc::new(Platform) as Arc<dyn AccessibilityPlatform>));
        old.map_or(std::ptr::null_mut(), |(v, _)| v)
    }
    #[repr(C)]
    #[derive(Default)]
    struct ScribbleField {
        id: u64,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        focused: bool,
    }

    // Main only. Return a copy so no UIKit call holds the field lock.
    #[no_mangle]
    extern "C" fn lith_ios_scribble_field(index: usize) -> ScribbleField {
        let session = current();
        let table = session.edit.field_table.lock();
        let Some(f) = table.0.iter().rev().nth(index) else { return ScribbleField::default() };
        let b = f.bounds;
        ScribbleField { id: f.id.0, x: b.x0, y: b.y0, width: b.width(), height: b.height(), focused: f.focused }
    }

    #[no_mangle]
    extern "C" fn lith_ios_ax_activate() {
        let _scope = CallbackScope::enter();
        if attached() && !current().ax.active.swap(true, Ordering::AcqRel) {
            if let Some(h) = host() {
                h.activate();
            }
        }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_ios_ax_action(id: u64, bit: u32, value: Text) -> bool {
        let _scope = CallbackScope::enter();
        if !attached() || !bit.is_power_of_two() {
            return false;
        }
        let Some(&action) = ACTIONS.get(bit.trailing_zeros() as usize) else {
            return false;
        };
        let Some(h) = host() else { return false };
        let data = if action == Action::SetValue {
            if value.bytes.is_null() || value.len > isize::MAX as usize {
                return false;
            }
            // The caller holds the NSData for this synchronous callback only.
            let Ok(s) =
                std::str::from_utf8(unsafe { std::slice::from_raw_parts(value.bytes, value.len) })
            else {
                return false;
            };
            Some(ActionData::Value(s.into()))
        } else {
            None
        };
        h.action(ActionRequest {
            target_node: NodeId(id),
            target_tree: TreeId::ROOT,
            action,
            data,
        });
        true
    }
    pub(in crate::a11y) fn apply(update: TreeUpdate) {
        let Some((view, snapshot)) = ENDPOINTS
            .with_borrow_mut(|e| e.get_mut(&current().id).map(|(v, t)| (*v, t.apply(update))))
        else {
            return;
        };
        *current().edit.field_table.lock() = snapshot.fields;
        let rows: Vec<_> = snapshot
            .rows
            .iter()
            .map(|r| Element {
                id: r.id,
                label: r.label.as_str().into(),
                value: r.value.as_str().into(),
                hint: r.hint.as_str().into(),
                x: r.bounds.x0,
                y: r.bounds.y0,
                width: r.bounds.width(),
                height: r.bounds.height(),
                traits: r.traits,
                actions: r.actions,
            })
            .collect();
        // All strings are copied synchronously. No adapter borrow survives re-entry.
        unsafe {
            lith_ios_ax_publish(
                view,
                rows.as_ptr(),
                rows.len(),
                snapshot.modal,
                snapshot.focus,
            )
        }
    }
}
