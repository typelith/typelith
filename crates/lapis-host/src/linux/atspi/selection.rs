//! `org.a11y.atspi.Selection` on a container whose children can be selected (list boxes, trees, tab
//! lists, grids): the selected children read AccessKit's `selected` state; selecting or deselecting one is a `Click`
//! on it (what a Lapis option does when pressed), queued through the host like every other action. Clearing or
//! selecting everything only makes sense in a multi-selectable container.
use super::tree::Model;
use accesskit::{Action, NodeId};
use accesskit_consumer::{common_filter as filter, NodeRef};
use lith_dbus::server::{MethodError, MethodResult};
use lith_dbus::Value;

fn local(n: &NodeRef) -> NodeId {
    n.locate().0
}

/// The selectable children (in AT order) with whether each is selected.
fn items<'a>(n: &NodeRef<'a>) -> Vec<(NodeRef<'a>, bool)> {
    n.filtered_children(filter).filter_map(|c| c.is_selected().map(|s| (c, s))).collect()
}

/// Whether `n` exports `Selection`: some child can be selected.
pub fn container(n: &NodeRef) -> bool {
    n.filtered_children(filter).any(|c| c.is_selected().is_some())
}

/// The selected children.
pub fn selected(n: &NodeRef) -> Vec<NodeId> {
    items(n).into_iter().filter(|(_, s)| *s).map(|(c, _)| local(&c)).collect()
}

/// Answers a `Selection` method; the clicks to queue (once the model lock is released) come back with it.
pub fn call(m: &Model, n: &NodeRef, method: &str, args: &[Value]) -> (MethodResult, Vec<(NodeId, Action)>) {
    let i = match args.first() {
        Some(Value::I32(v)) => *v,
        _ => -1,
    };
    let b = |v: bool| -> MethodResult { Ok(vec![Value::Bool(v)]) };
    let all: Vec<NodeRef> = n.filtered_children(filter).collect();
    let child = usize::try_from(i).ok().and_then(|k| all.get(k));
    let picked = selected(n);
    let nth_selected = usize::try_from(i).ok().and_then(|k| picked.get(k)).copied();
    let multi = n.is_multiselectable();
    let click = |ids: Vec<NodeId>| -> (MethodResult, Vec<(NodeId, Action)>) {
        let ok = !ids.is_empty();
        (b(ok), ids.into_iter().map(|id| (id, Action::Click)).collect())
    };
    match method {
        "GetSelectedChild" => (Ok(vec![nth_selected.map_or_else(super::tree::null_reference, |id| m.reference(super::tree::Target::Node(id)))]), vec![]),
        "IsChildSelected" => (b(child.is_some_and(|c| c.is_selected() == Some(true))), vec![]),
        "SelectChild" => match child {
            Some(c) if c.is_selected() == Some(true) => (b(true), vec![]),
            Some(c) if c.is_selected() == Some(false) => click(vec![local(c)]),
            _ => (b(false), vec![]),
        },
        // deselecting is only possible where pressing a selected item toggles it
        "DeselectChild" => match child {
            Some(c) if c.is_selected() == Some(true) && multi => click(vec![local(c)]),
            _ => (b(false), vec![]),
        },
        "DeselectSelectedChild" => match nth_selected {
            Some(id) if multi => click(vec![id]),
            _ => (b(false), vec![]),
        },
        "SelectAll" if multi => {
            let rest: Vec<NodeId> = items(n).into_iter().filter(|(_, s)| !*s).map(|(c, _)| local(&c)).collect();
            if rest.is_empty() {
                (b(true), vec![])
            } else {
                click(rest)
            }
        }
        "ClearSelection" if multi => {
            if picked.is_empty() {
                (b(true), vec![])
            } else {
                click(picked)
            }
        }
        "SelectAll" | "ClearSelection" => (b(false), vec![]),
        _ => (Err(MethodError::unknown_method(super::interfaces::SELECTION, method)), vec![]),
    }
}
