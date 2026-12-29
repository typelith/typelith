//! The form projection of a committed AccessKit tree. Bounds here are device
//! pixels (the root transform already includes scale). Never retain secure text.
use super::LithTextTraits;
use accesskit::{NodeId, Rect, Role, TextDirection};
use accesskit_consumer::Tree;
use lapis_edit::ios::{content_type as content, keyboard_type as keyboard};
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Field {
    pub id: NodeId,
    pub bounds: Rect,
    pub focused: bool,
    pub traits: LithTextTraits,
    pub direction: Option<TextDirection>,
    pub value: Arc<[u16]>,
    pub label: Option<String>,
}

#[derive(Default, Clone, PartialEq)]
pub(crate) struct FieldTable(pub Vec<Field>);

/// Walk in paint order. A later visible modal replaces the previous scope;
/// siblings outside that scope remain candidates for a still later modal.
pub(crate) fn visible(tree: &Tree) -> (bool, Vec<(accesskit_consumer::NodeRef<'_>, Rect)>) {
    let root = tree.state().root();
    let mut stack = vec![(root, None::<Rect>, 0usize)];
    let mut scope = 0;
    let mut rows = Vec::new();
    while let Some((node, clip, parent)) = stack.pop() {
        if node.is_hidden() { continue; }
        let bounds = node.bounding_box().map(|r| clip.map_or(r, |c| c.intersect(r)));
        let visible = bounds.filter(|r| r.width() > 0. && r.height() > 0.
            && [r.x0, r.y0, r.x1, r.y1].iter().all(|v| v.is_finite()));
        let mut branch = parent;
        if node.is_modal() {
            if bounds.is_some() && visible.is_none() { continue; }
            scope += 1;
            branch = scope;
            rows.clear();
        }
        let clip = if node.is_root() || node.clips_children() { bounds.or(clip) } else { clip };
        if !node.is_password_input() {
            stack.extend(node.children().rev().map(|child| (child, clip, branch)));
        }
        if branch == scope {
            if let Some(b) = visible { rows.push((node, b)); }
        }
    }
    (scope != 0, rows)
}

impl FieldTable {
    #[cfg(any(windows, target_os = "ios", test))]
    pub fn hit(&self, x: f64, y: f64) -> Option<&Field> {
        self.0.iter().rev().find(|f| f.bounds.contains(accesskit::Point::new(x, y)))
    }

    pub fn project(tree: &Tree, active: Option<LithTextTraits>) -> Self {
        Self::from_rows(&visible(tree).1, active)
    }

    pub fn from_rows(rows: &[(accesskit_consumer::NodeRef<'_>, Rect)], active: Option<LithTextTraits>) -> Self {
        let mut fields = Vec::new();
        for (node, bounds) in rows {
            if node.is_text_input() && !node.is_read_only_or_disabled() {
                let bounds = *bounds;
                let focused = node.is_focused_in_tree();
                let (keyboard_type, content_type) = match node.role() {
                    Role::PasswordInput => (keyboard::DEFAULT, content::PASSWORD),
                    Role::EmailInput => (keyboard::EMAIL, content::EMAIL),
                    Role::PhoneNumberInput => (keyboard::PHONE_PAD, content::TELEPHONE),
                    Role::NumberInput => (keyboard::DECIMAL_PAD, content::NONE),
                    Role::UrlInput => (keyboard::URL, content::URL),
                    _ => (keyboard::DEFAULT, content::NONE),
                };
                let mut traits = active.filter(|_| focused).unwrap_or(LithTextTraits {
                    keyboard_type,
                    content_type,
                    flags: u32::from(node.is_multiline()) << 1,
                    ..Default::default()
                });
                if traits.content_type == content::NONE {
                    traits.content_type = content_type;
                }
                if node.role() == Role::PasswordInput {
                    traits.flags |= 1;
                }
                let value = if traits.flags & 1 != 0 {
                    String::new()
                } else if node.supports_text_ranges() {
                    node.document_range().text()
                } else {
                    node.value().unwrap_or_default()
                };
                fields.push(Field {
                    id: node.locate().0,
                    bounds,
                    focused,
                    traits,
                    direction: node.data().text_direction(),
                    label: node.label(),
                    value: value.encode_utf16().collect(),
                });
            }
        }
        Self(fields)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use accesskit::{Affine, Node, TreeId, TreeInfo, TreeUpdate};

    #[test]
    fn top_visible_sibling_modal_owns_unfocused_handwriting() {
        let mut root = Node::new(Role::Window);
        root.set_bounds(Rect::new(0., 0., 100., 100.));
        root.set_children(vec![NodeId(2), NodeId(4), NodeId(6), NodeId(7)]);
        let mut nodes = vec![(NodeId(1), root)];
        for id in [2, 4, 7] {
            let mut sheet = Node::new(Role::Dialog);
            sheet.set_modal();
            sheet.set_bounds(Rect::new(0., 0., 80., 80.));
            sheet.set_clips_children();
            if id == 7 { sheet.set_hidden(); }
            sheet.set_children(vec![NodeId(id + 1)]);
            let mut input = Node::new(Role::TextInput);
            input.set_bounds(Rect::new(10., 10., 100., 100.));
            nodes.extend([(NodeId(id), sheet), (NodeId(id + 1), input)]);
        }
        let mut back = Node::new(Role::TextInput);
        back.set_bounds(Rect::new(0., 0., 100., 100.));
        nodes.push((NodeId(6), back));
        let tree = Tree::new(TreeUpdate { nodes, tree: Some(TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: NodeId(6) }, true);
        let table = FieldTable::project(&tree, None);
        assert_eq!(table.0.len(), 1);
        let field = table.hit(12., 12.).unwrap();
        assert_eq!(field.id, NodeId(5));
        assert!(!field.focused);
        assert!(table.hit(90., 12.).is_none());
    }

    #[test]
    fn scaled_clipped_fields_keep_full_ids_and_redact_passwords() {
        let id = NodeId((1 << 40) + 2);
        let mut root = Node::new(Role::Window);
        root.set_bounds(Rect::new(0., 0., 100., 100.));
        root.set_transform(Affine::scale(2.));
        root.set_children(vec![id, NodeId(2), NodeId(3)]);
        let mut password = Node::new(Role::PasswordInput);
        password.set_bounds(Rect::new(-5., 5., 40., 20.));
        password.set_value("secret");
        let mut email = Node::new(Role::EmailInput);
        email.set_bounds(Rect::new(10., 10., 80., 20.));
        email.set_value("a😀");
        let mut hidden = email.clone();
        hidden.set_hidden();
        let tree = Tree::new(
            TreeUpdate {
                nodes: vec![
                    (NodeId(1), root),
                    (id, password),
                    (NodeId(2), email),
                    (NodeId(3), hidden),
                ],
                tree: Some(TreeInfo::new(NodeId(1))),
                tree_id: TreeId::ROOT,
                focus: id,
            },
            true,
        );
        let table = FieldTable::project(
            &tree,
            Some(LithTextTraits {
                content_type: content::NEW_PASSWORD,
                ..Default::default()
            }),
        );
        assert_eq!(table.0.len(), 2);
        let field = &table.0[0];
        assert_eq!(field.id, id);
        assert_eq!(field.bounds, Rect::new(0., 10., 80., 40.));
        assert!(field.focused && field.value.is_empty());
        assert_eq!(field.traits.content_type, content::NEW_PASSWORD);
        assert_eq!(field.traits.flags & 1, 1);
        assert_eq!(table.0[1].traits.content_type, content::EMAIL);
        assert_eq!(&*table.0[1].value, &[97, 0xd83d, 0xde00]);
    }
}

#[cfg(windows)]
#[derive(Default)]
pub(crate) struct Projection(Option<Tree>);

#[cfg(windows)]
impl Projection {
    pub fn apply(
        &mut self,
        update: accesskit::TreeUpdate,
        traits: Option<LithTextTraits>,
    ) -> FieldTable {
        use crate::a11y::MirrorTree;
        self.0.project(update)
            .map(|t| FieldTable::project(t, traits))
            .unwrap_or_default()
    }
}
