//! Whether an update fits the tree the adapter has. AccessKit panics on one that does not, halfway through it, and in a callback of the
//! platform that ends the program. Such an update is a defect of ours, but a screen reader's tree is not worth the user's program: the
//! update is refused before anything of it is applied, and the whole tree is asked for again.
use accesskit::{NodeId, TreeUpdate};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

/// So often in [`SPAN_MS`] the whole tree is asked for again; then the adapter keeps what it has until the time is over.
const AGAIN: u32 = 3;
const SPAN_MS: f64 = 60_000.0;

/// The shape of the tree the adapter has. Empty until a whole tree came, and what is not whole is dropped until then.
#[derive(Default)]
pub struct Known {
    /// Every node with its parent (the root: itself) and its children.
    nodes: HashMap<NodeId, (NodeId, Vec<NodeId>)>,
    root: Option<NodeId>,
    refused: u32,
    /// When the first of the `refused` was.
    since: f64,
    /// Refused without asking again: the next update after the time does.
    owed: bool,
}

#[derive(Debug, PartialEq)]
pub enum Verdict {
    Apply,
    /// There is no whole tree yet for it to change.
    Drop,
    /// It does not fit; `again`: ask for the whole tree. Neither names nor values are in `why`.
    Refuse { why: String, again: bool },
    /// The time is over: ask for the whole tree.
    Again,
}

impl Known {
    /// The adapter starts anew: only a whole tree is of use.
    pub fn reset(&mut self) {
        self.nodes.clear();
        self.root = None;
    }

    pub fn admit(&mut self, update: &TreeUpdate, now: f64) -> Verdict {
        if let Some(tree) = &update.tree {
            self.nodes.clear();
            self.root = Some(tree.root);
        }
        let Some(root) = self.root else {
            let again = self.owed && now - self.since >= SPAN_MS;
            if again { self.owed = false; }
            return if again { Verdict::Again } else { Verdict::Drop };
        };
        let Err(why) = self.apply(update, root) else { return Verdict::Apply };
        self.reset();
        if self.refused == 0 || now - self.since >= SPAN_MS { (self.refused, self.since) = (0, now); }
        self.refused += 1;
        self.owed = self.refused > AGAIN;
        Verdict::Refuse { why, again: !self.owed }
    }

    /// What was a tree stays one: every node but the root is the child of exactly one other. AccessKit takes some updates that break
    /// this, and panics later. After an error nothing here is of use.
    fn apply(&mut self, update: &TreeUpdate, root: NodeId) -> Result<(), String> {
        let (mut sent, mut parents) = (HashSet::new(), HashMap::new());
        let (mut twice, mut missing) = (vec![], vec![]);
        for (id, node) in &update.nodes {
            if !sent.insert(*id) { twice.push(*id); }
            for child in node.children() {
                if *child == root || parents.insert(*child, *id).is_some() { twice.push(*child); }
            }
        }
        missing.extend(parents.keys().filter(|child| !sent.contains(child) && !self.nodes.contains_key(child)));
        // One whose parent is not in the update is still that one's child.
        let loose: HashSet<NodeId> = update.nodes.iter()
            .filter(|(id, _)| *id != root && !parents.contains_key(id) && self.nodes.get(id).is_none_or(|(parent, _)| sent.contains(parent)))
            .map(|(id, _)| *id).collect();
        let mut gone = vec![];
        let mut moved = vec![];
        for (id, node) in &update.nodes {
            // Keep the old parent until the move check below, even when the child itself was sent.
            let parent = self.nodes.get(id).map(|n| n.0).or_else(|| parents.get(id).copied()).unwrap_or(*id);
            let old = self.nodes.insert(*id, (parent, node.children().to_vec()));
            gone.extend(old.into_iter().flat_map(|(_, children)| children).filter(|child| !parents.contains_key(child)));
        }
        for (child, parent) in &parents {
            if let Some(node) = self.nodes.get_mut(child) {
                let old = std::mem::replace(&mut node.0, *parent);
                if old != *parent && !sent.contains(&old) { moved.push((*child, old)); }
            }
        }
        while let Some(id) = gone.pop() {
            let children = self.nodes.remove(&id).map(|n| n.1).unwrap_or_default();
            gone.extend(children.into_iter().filter(|child| !parents.contains_key(child)));
        }
        // Or its parent went, and it with that.
        let stray = update.nodes.iter().filter(|(id, _)| loose.contains(id) || !self.nodes.contains_key(id));
        twice.extend(moved.into_iter().filter(|(_, old)| self.nodes.contains_key(old)).map(|(child, _)| child));

        let mut why = String::new();
        let mut list = |what: &str, all: Vec<String>| if !all.is_empty() {
            let more = if all.len() > 8 { ", …" } else { "" };
            let _ = write!(why, "{}{} {what}: {}{more}", if why.is_empty() { "" } else { "; " }, all.len(), all[..all.len().min(8)].join(", "));
        };
        let numbers = |mut all: Vec<NodeId>| { all.sort_unstable(); all.iter().map(|id| format!("#{}", id.0)).collect() };
        list("without a parent", stray.map(|(id, n)| format!("#{} {:?}", id.0, n.role())).collect());
        list("named as a child but not there", numbers(missing));
        list("there twice", numbers(twice));
        if why.is_empty() && !self.nodes.contains_key(&update.focus) { why = format!("the focus is not there: #{}", update.focus.0); }
        if !why.is_empty() { return Err(why); }
        if !self.nodes.contains_key(&root) { return Err(format!("the root is not there: #{}", root.0)); }

        // Every changed edge has a sent parent. Follow its chain through unchanged ancestors too, once per node.
        let mut seen = HashMap::new();
        for start in sent {
            let mut id = start;
            while id != root {
                if let Some(previous) = seen.insert(id, start) {
                    if previous == start { return Err(format!("parent cycle at #{}", id.0)); }
                    break; // a previous chain already reached the root
                }
                id = self.nodes.get(&id).ok_or_else(|| format!("missing ancestor #{}", id.0))?.0;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use accesskit::{Node, Role, TreeId, TreeInfo};
    use accesskit_consumer::Tree;

    fn update(full: bool, focus: u64, nodes: &[(u64, &[u64])]) -> TreeUpdate {
        let node = |children: &[u64]| {
            let mut n = Node::new(Role::ScrollView);
            n.set_label("a secret");
            n.set_children(children.iter().map(|&c| NodeId(c)).collect::<Vec<_>>());
            n
        };
        TreeUpdate {
            nodes: nodes.iter().map(|&(id, children)| (NodeId(id), node(children))).collect(),
            tree: full.then(|| TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: NodeId(focus),
        }
    }

    #[test]
    fn it_says_which_nodes_and_not_what_is_in_them() {
        let refused = |u: &TreeUpdate| {
            let mut known = Known::default();
            assert_eq!(known.admit(&update(true, 1, &[(1, &[2]), (2, &[])]), 0.), Verdict::Apply);
            match known.admit(u, 0.) { Verdict::Refuse { why, again: true } => why, other => panic!("{other:?}") }
        };
        assert_eq!(refused(&update(false, 1, &[(1753, &[])])), "1 without a parent: #1753 ScrollView");
        assert_eq!(refused(&update(false, 1, &[(1, &[2, 3])])), "1 named as a child but not there: #3");
        assert_eq!(refused(&update(false, 1, &[(1, &[2, 2])])), "1 there twice: #2");
        assert_eq!(refused(&update(false, 1, &[(1, &[]), (2, &[])])), "1 without a parent: #2 ScrollView");
        assert_eq!(refused(&update(false, 1, &[(1, &[2]), (1, &[])])), "1 there twice: #1");
        assert_eq!(refused(&update(false, 2, &[(1, &[])])), "the focus is not there: #2");
        assert_eq!(refused(&update(true, 2, &[(2, &[2])])), "the root is not there: #1");
        assert!(refused(&update(true, 1, &[(1, &[]), (2, &[3]), (3, &[2])])).contains("cycle"));
        assert!(refused(&update(false, 1, &[(1, &[]), (2, &[2])])).contains("cycle"));
        let many: Vec<(u64, &[u64])> = (10..30).map(|id| (id, &[][..])).collect();
        assert!(refused(&update(false, 1, &many)).ends_with("#17 ScrollView, …"));
    }

    #[test]
    fn moving_a_sent_child_requires_its_old_parent_to_release_it() {
        let mut known = Known::default();
        let whole = update(true, 1, &[(1, &[2, 3]), (2, &[]), (3, &[])]);
        assert_eq!(known.admit(&whole, 0.), Verdict::Apply);
        let moved = update(false, 1, &[(2, &[3]), (3, &[])]);
        assert!(matches!(known.admit(&moved, 0.), Verdict::Refuse { .. }));
        assert_eq!(known.admit(&update(true, 1, &[(1, &[2, 4]), (2, &[]), (4, &[3]), (3, &[])]), 0.), Verdict::Apply);
        assert_eq!(known.admit(&update(false, 1, &[(1, &[2]), (2, &[3]), (3, &[])]), 0.), Verdict::Apply);
    }

    #[test]
    fn it_asks_again_three_times_a_minute() {
        let mut known = Known::default();
        let (whole, bad) = (update(true, 1, &[(1, &[])]), update(false, 1, &[(9, &[])]));
        assert_eq!(known.admit(&bad, 0.), Verdict::Drop, "nothing to change yet");
        for n in 0..5 {
            assert_eq!(known.admit(&whole, f64::from(n)), Verdict::Apply);
            assert!(matches!(known.admit(&bad, f64::from(n)), Verdict::Refuse { again, .. } if again == (n < 3)), "{n}");
        }
        // Nobody was asked: until the minute is over the tree stays as it is, then the next update asks.
        assert_eq!(known.admit(&bad, 59_000.), Verdict::Drop);
        assert_eq!(known.admit(&bad, 60_000.), Verdict::Again);
        assert_eq!(known.admit(&bad, 60_001.), Verdict::Drop);
        assert_eq!(known.admit(&whole, 60_002.), Verdict::Apply);
        assert!(matches!(known.admit(&bad, 60_003.), Verdict::Refuse { again: true, .. }));
    }

    /// The changes of a tree of nine, one in five of them spoilt: AccessKit takes all that is let through, and what is not spoilt is let through.
    #[test]
    fn it_refuses_what_accesskit_does_not_take() {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move |n: u64| { state ^= state << 13; state ^= state >> 7; state ^= state << 17; state % n };
        let (mut taken, mut refused) = (0, 0);
        for _ in 0..2000 {
            let (mut known, mut tree) = (Known::default(), None::<Tree>);
            // 0: not in the tree. A parent comes before its children, so that there are no cycles.
            let mut parents = [0u64; 10];
            let mut sent = HashMap::<u64, Vec<u64>>::new();
            for step in 0..12 {
                for _ in 0..3 {
                    let id = 2 + next(8);
                    parents[id as usize] = next(id);
                }
                let mut now = HashMap::from([(1, vec![])]);
                for id in 2..10 {
                    if let Some(children) = now.get_mut(&parents[id as usize]) {
                        children.push(id);
                        now.insert(id, vec![]);
                    }
                }
                let mut nodes: Vec<(u64, Vec<u64>)> = now.iter().filter(|(id, c)| sent.get(id) != Some(c)).map(|(id, c)| (*id, c.clone())).collect();
                sent = now;
                let mut focus = 1;
                let spoilt = next(5) == 0;
                if spoilt {
                    let (at, any) = (next(nodes.len().max(1) as u64) as usize, 2 + next(8));
                    match next(4) {
                        0 => focus = any,
                        1 if nodes.iter().all(|n| n.0 != any) => nodes.push((any, vec![])),
                        2 if at < nodes.len() => { nodes.remove(at); }
                        _ if at < nodes.len() => nodes[at].1.push(any),
                        _ => {}
                    }
                }
                let nodes: Vec<(u64, &[u64])> = nodes.iter().map(|(id, c)| (*id, &c[..])).collect();
                let u = update(step == 0, focus, &nodes);
                let verdict = known.admit(&u, 0.);
                let fits = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    use crate::a11y::MirrorTree;
                    tree.project(u);
                })).is_ok();
                let admitted = verdict == Verdict::Apply;
                assert!(if admitted { fits } else { spoilt }, "{verdict:?} for {nodes:?}");
                if admitted { taken += 1; } else { refused += 1; }
                // what comes next was not made for this tree
                if spoilt { break; }
            }
        }
        assert!(taken > 1000 && refused > 1000, "{taken} {refused}");
    }
}
