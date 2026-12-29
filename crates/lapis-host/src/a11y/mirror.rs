use accesskit::TreeUpdate;
use accesskit_consumer::{Tree, TreeChangeHandler};

pub enum MirrorUpdate<'a> {
    Replaced { old: Option<Box<Tree>>, current: &'a Tree },
    Incremental(&'a Tree),
    NoRoot,
}

/// Apply native and headless updates with identical root replacement semantics.
pub trait MirrorTree {
    fn apply_update(&mut self, update: TreeUpdate, focused: bool, changes: &mut impl TreeChangeHandler) -> MirrorUpdate<'_>;

    fn project(&mut self, update: TreeUpdate) -> Option<&Tree> {
        use accesskit_consumer::NodeRef;
        struct Silent;
        impl TreeChangeHandler for Silent {
            fn node_added(&mut self, _: &NodeRef) {}
            fn node_updated(&mut self, _: &NodeRef, _: &NodeRef) {}
            fn focus_moved(&mut self, _: Option<&NodeRef>, _: Option<&NodeRef>) {}
            fn node_removed(&mut self, _: &NodeRef) {}
        }
        match self.apply_update(update, true, &mut Silent) {
            MirrorUpdate::Replaced { current, .. } | MirrorUpdate::Incremental(current) => Some(current),
            MirrorUpdate::NoRoot => None,
        }
    }
}

impl MirrorTree for Option<Tree> {
    fn apply_update(&mut self, update: TreeUpdate, focused: bool, changes: &mut impl TreeChangeHandler) -> MirrorUpdate<'_> {
        if update.tree.is_some() {
            let old = self.take().map(Box::new);
            let current = self.insert(Tree::new(update, focused));
            MirrorUpdate::Replaced { old, current }
        } else if let Some(tree) = self {
            tree.update_and_process_changes(update, changes);
            MirrorUpdate::Incremental(tree)
        } else {
            MirrorUpdate::NoRoot
        }
    }
}
