//! Editable surface geometry and native input routing.
use super::{
    edit::{on_editor, rect4, run_effects},
    LapisCompositor,
};
use crate::{
    compositor::editable::{Block, Fragment, Item, ItemKind, Root},
    ui::{
        scene::group_id,
        inline::K_TEXT_EL,
        tree::{Ui, K_TEXT},
    },
    wire::EditLayerRec,
};
use lapis_edit::{
    core::FieldConfig,
    keymap::KeyFlavor,
    rich::*,
    surface::{MainEditState, NS_NOT_FOUND},
    utf16, Affine2, Affinity, FieldTransform, Rect, RunKind, TextGeometry,
};
use crate::segments::protocol::EditCommand;
use std::{collections::{HashMap, HashSet}, sync::Arc};

/// An inline element whose whole text is a newline.
fn breaks_line(ui: &Ui, mut node: i64) -> bool {
    while ui.kind(node) == K_TEXT_EL {
        let first = ui.first_child(node);
        if first == 0 || ui.next_sibling(first) != 0 {
            return false;
        }
        node = first;
    }
    ui.kind(node) == K_TEXT && ui.text(node) == [10]
}
fn collect(ui: &Ui, node: i64, atoms: &HashSet<i64>, block: i64, out: &mut Vec<Leaf>) {
    let atom = atoms.contains(&node);
    if atom || ui.kind(node) == K_TEXT {
        out.push(Leaf {
            id: node,
            block: if block == 0 { ui.parent(node) } else { block },
            text: (!atom).then(|| ui.text(node).to_vec()),
            line_break: atom && breaks_line(ui, node),
        });
        return;
    }
    let block = if ui.is_para_owner(ui.need(node)) {
        node
    } else {
        block
    };
    let mut child = ui.first_child(node);
    while child != 0 {
        collect(ui, child, atoms, block, out);
        child = ui.next_sibling(child)
    }
}
fn leaves(ui: &Ui, root: i64, atoms: &HashSet<i64>) -> Vec<Leaf> {
    let mut out = vec![];
    if ui.valid(root) {
        collect(ui, root, atoms, 0, &mut out)
    }
    out
}
impl LapisCompositor {
    pub(super) fn surface_write<R: Send + 'static>(
        &self,
        op: impl FnOnce(&mut MainEditState) -> R + Send + 'static,
    ) -> R {
        let _scope = self.enter_host();
        let (r, eff) = on_editor(&self.edit.main, move |t| {
            let r = op(t);
            (r, t.surface.take_effects())
        });
        run_effects(eff);
        r
    }
    fn origin_among(&self, node: i64, known: &mut HashMap<u32, [f64; 2]>) -> [f32; 2] {
        let (tree, node) = (self.hit_tree(self.root), self.ui.index(node));
        tree.in_frame(|| tree.position_among(node, known)).map(|v| v as f32)
    }
    pub(super) fn origin_of(&self, node: i64) -> [f32; 2] {
        let tree = self.hit_tree(self.root);
        tree.in_frame(|| tree.absolute_position(self.ui.index(node), 0)).map(|v| v as f32)
    }
}
impl LapisCompositor {
    pub fn surface_atomic(&mut self, node: f64, enabled: bool) {
        self.edit.laid.clear();
        if enabled {
            self.edit.atoms.insert(node as i64);
        } else {
            self.edit.atoms.remove(&(node as i64));
        }
    }
    pub fn surface_open(&mut self, root: f64, read_only: bool) -> f64 {
        self.edit_platform();
        let leaves = leaves(&self.ui, root as i64, &self.edit.atoms);
        let sid = self
            .surface_write(move |t| {
                let sid = t.open_surface(leaves, Rules::default())?;
                t.platform.core_mut(sid)?.set_config(FieldConfig { multiline: true, read_only, ..Default::default() });
                Some(sid)
            })
            .unwrap_or(0);
        if sid != 0 {
            let mut source = self.edit.paint.lock();
            source.main = Some(self.edit.main.clone());
            source.roots.insert(
                sid,
                Root {
                    group: group_id(root as u32),
                    ..Default::default()
                },
            );
            drop(source);
            if let Some(transport) = self.transport() {
                transport.frames.lock().editable = Some(self.edit.paint.clone())
            }
        }
        sid as f64
    }
    pub fn surface_close(&mut self, sid: f64) {
        self.surface_write(move |t| t.close_surface(sid as u64));
        self.edit.laid.remove(&(sid as u64));
        let mut p = self.edit.paint.lock();
        if let Some(r) = p.roots.remove(&(sid as u64)) {
            p.cleared.push(r.group);
        }
    }
    pub fn surface_focus(&mut self, sid: f64, active: bool) {
        // On iOS the surface is a session view like a field's (UITextInput, the system's caret and handles).
        let ios = self.edit.ios;
        self.surface_write(move |t| {
            let sid = sid as u64;
            if !t.is_surface(sid) {
                return;
            }
            if active {
                t.activate(sid);
                if ios {
                    t.ios_open(sid, lapis_edit::ios::ViewKind::Editable, Default::default());
                }
            } else if t.surface.active == sid {
                let marked = t.has_marked_text();
                t.unmark_text();
                t.after_message(marked);
                t.deactivate(sid);
                t.ios_close(sid, false);
            }
        });
        if ios {
            super::edit_ios::schedule(&self.edit.main);
        }
    }
    pub fn surface_key(&mut self, sid: f64, key: &str, code: &str, mods: f64) -> bool {
        let (key, code) = (key.to_owned(), code.to_owned());
        // Script input shares the same clipboard as ordinary headless fields.
        // Live OS keyboard callbacks use SurfaceTextInput::intent.
        let mut memory = std::mem::take(&mut self.edit.memory);
        let (handled, memory) = self.surface_write(move |t| {
            let flavor = if cfg!(target_vendor = "apple") {
                KeyFlavor::Apple
            } else {
                KeyFlavor::Other
            };
            let handled = t.surface.active == sid as u64
                && t.surface_key_with(&key, &code, mods as u32, flavor, Some(&mut memory));
            (handled, memory)
        });
        self.edit.memory = memory;
        handled
    }
    pub fn surface_ime(
        &mut self,
        sid: f64,
        op: f64,
        text: &str,
        a: f64,
        b: f64,
        start: f64,
        end: f64,
    ) {
        let text = text.to_owned();
        self.surface_write(move |t| {
            if t.surface.active != sid as u64 || !t.is_surface(sid as u64) {
                return;
            }
            let loc = if start < 0. {
                NS_NOT_FOUND
            } else {
                start as u64
            };
            let len = (end - start) as u64;
            match op as u32 {
                0 => t.set_marked_text(&utf16(&text), a as u64, (b - a) as u64, loc, len),
                1 => t.insert_text(&utf16(&text), loc, len),
                2 => t.unmark_text(),
                3 => {
                    t.apply_command(Some(lapis_edit::keymap::Command::Cancel), None);
                }
                4 => {
                    t.do_command(&text, None);
                }
                _ => {}
            }
        })
    }
    pub fn surface_select_at(
        &mut self,
        sid: f64,
        x: f64,
        y: f64,
        granularity: f64,
        extend: bool,
    ) -> bool {
        self.surface_write(move |t| t.program(|t| {
            t.editable(sid as u64)
                .is_some_and(|(s, c)| s.select_at(c, x as f32, y as f32, granularity as u8, extend))
        }))
    }
    pub fn surface_select(
        &mut self,
        sid: f64,
        base: f64,
        anchor: f64,
        start: f64,
        head: f64,
        end: f64,
    ) -> bool {
        let sel = if head == 0. {
            SurfaceSelection::Node(anchor as i64)
        } else {
            SurfaceSelection::Text {
                anchor: Point {
                    leaf: anchor as i64,
                    offset: start as u32,
                },
                head: Point {
                    leaf: head as i64,
                    offset: end as u32,
                },
            }
        };
        self.surface_write(move |t| t.program(|t| {
            t.editable(sid as u64)
                .is_some_and(|(s, c)| s.select(c, base as u64, sel))
        }))
    }
    pub fn surface_commit(&mut self, sid: f64, root: f64, base: f64) -> bool {
        use crate::ui::tree::{D_NEW, D_STRUCT, D_TEXT};
        if !self.ui.valid(root as i64) {
            return false;
        }
        self.edit.laid.remove(&(sid as u64));
        let mut changed = vec![];
        let simple = self.ui.removed().is_empty()
            && self.ui.dirty().iter().all(|&id| {
                if !self.ui.valid(id) {
                    return false;
                }
                let flags = self.ui.dirty_flags(id);
                if flags & (D_NEW | D_STRUCT) != 0 {
                    return false;
                }
                if flags & D_TEXT != 0 && self.ui.kind(id) == K_TEXT {
                    changed.push((id, self.ui.text(id).to_vec()))
                }
                true
            });
        if simple
            && !changed.is_empty()
            && self.surface_write(move |t| t.program(|t| {
                t.editable(sid as u64)
                    .is_some_and(|(s, c)| s.acknowledge(c, base as u64, &changed))
            }))
        {
            return true;
        }
        self.edit.paint.lock().counters.full_commits += 1;
        let tree = leaves(&self.ui, root as i64, &self.edit.atoms);
        self.surface_write(move |t| t.program(|t| {
            t.editable(sid as u64)
                .is_some_and(|(s, c)| s.commit(c, base as u64, tree))
        }))
    }
    pub(super) fn query_geometry(&self, row: EditCommand) -> lith::Result<Vec<f64>> {
        if row.flags == 3 {
            let root = row.target as i64;
            return Ok(if self.ui.valid(root) { self.origin_of(root).map(f64::from).to_vec() } else { vec![0., 0.] });
        }
        if row.flags == 4 {
            let container = self.scroll_target(row.target);
            if container == 0. { return Ok(vec![]); }
            let top = row.head - self.anchored_at(container, 1.);
            let bottom = self.ui.node_box(container as i64)[3] - top;
            return Ok(if top.min(bottom) <= 24. { vec![container, if top < bottom { -12. } else { 12. }] } else { vec![] });
        }
        let mut main = self.edit.main.lock();
        let Some((s, c)) = main.editable(row.target as u64) else { return Ok(vec![]) };
        let leaf = row.anchor as i64;
        let offset = row.start as u32;
        Ok(match row.flags {
            0 => s.caret_rect(c, Point { leaf, offset }).map(|r| rect4(r).to_vec()).unwrap_or_default(),
            1 => s.leaf_rects(c, leaf, offset..row.end as u32).into_iter().flat_map(rect4).collect(),
            2 => match s.hit_test(c, row.anchor as f32, row.head as f32) {
                Some(Ok(p)) => vec![p.leaf as f64, p.offset as f64],
                Some(Err(id)) => vec![id as f64],
                None => vec![],
            },
            _ => return Err("lapis: invalid surface query".into()),
        })
    }

    /// The innermost element with a background around a text within a block. It is drawn after what is of the block itself.
    fn filled_span(&self, text: i64, block: i64) -> Option<i64> {
        let mut p = self.ui.parent(text);
        while p != 0 && p != block {
            if self.ui.style(p).bg & 255 != 0 { return Some(p); }
            p = self.ui.parent(p);
        }
        None
    }

    fn surface_geometry(&mut self, root: i64, tree: &[Leaf], paint: &mut Root) -> TextGeometry {
        let mut known = HashMap::new();
        let [ox, oy] = self.origin_among(root, &mut known);
        let [_, _, w, h] = self.ui.node_box(root);
        let platform = self
            .session
            .as_ref()
            .is_some_and(|s| s.platform_text().unwrap_or(false));
        let mut geometry = TextGeometry::empty(root);
        geometry.content = Rect::new(0., 0., w as f32, h as f32);
        let mut paras = vec![];
        let mut start = 0;
        for block in tree.chunk_by(|a, b| a.block == b.block) {
            let sample = block.iter().find(|l| l.text.is_some());
            if let Some(first) = sample {
                let Some((g, units)) = self.ui.text_geometry(first.id) else {
                    continue;
                };
                let parent = self.ui.parent(first.id);
                let [x, y] = self.origin_among(parent, &mut known);
                let dx = x - ox + g.content.x;
                let dy = y - oy + g.content.y;
                for p in g.paragraphs.iter() {
                    let mut p = (**p).clone();
                    p.start += start;
                    p.top += dy;
                    for line in &mut p.lines {
                        line.x += dx
                    }
                    paras.push(Arc::new(p));
                }
                let mut items = vec![];
                for r in g.runs.iter() {
                    let caret = g.caret_rect(r.para_off, Affinity::Downstream);
                    match r.kind {
                        RunKind::Text { node, .. } => {
                            let font = self.ui.font_key(node);
                            let [nx, ny] = self.origin_among(node, &mut known);
                            paint.fragments.insert(
                                node,
                                Fragment {
                                    font,
                                    width: g.content.w as f64,
                                    x: (x + caret.x - nx) as f64,
                                    y: y + caret.y - ny,
                                    platform,
                                },
                            );
                            // A run on one line has an advance T0 can re-flow the rest of the line by
                            let end = g.caret_rect(r.para_off + r.len, Affinity::Upstream);
                            let advance = (end.y == caret.y).then(|| f64::from(end.x - caret.x));
                            items.push(Item { node, line: y + caret.y, kind: ItemKind::Text { advance } });
                        }
                        RunKind::Atomic { node } => {
                            items.push(Item { node, line: y + caret.y, kind: ItemKind::Atom { x: self.ui.node_box(node)[0] as f32 } });
                        }
                    }
                }
                paint.paragraphs.push(items);
                let end = start + units.len() as u32 + 1;
                let from = paint.blocks.len();
                let mut own = |node: i64, start: u32, end: u32| {
                    let group = group_id(node as u32);
                    match paint.blocks[from..].last_mut() {
                        Some(b) if b.group == group => b.end = end,
                        _ => {
                            let [bx, by] = self.origin_among(node, &mut known);
                            paint.blocks.push(Block { group, start, end, origin: [bx - ox, by - oy] });
                        }
                    }
                };
                let mut at = start;
                for r in g.runs.iter() {
                    let RunKind::Text { node, .. } = r.kind else { continue };
                    let Some(span) = self.filled_span(node, first.block) else { continue };
                    let a = start + r.para_off;
                    if a > at { own(first.block, at, a); }
                    at = a + r.len;
                    own(span, a, at);
                }
                own(first.block, at, end);
                start = end;
            } else {
                // Block widgets occupy one UTF-16 object replacement character each.
                for l in block {
                    let [x, y] = self.origin_among(l.id, &mut known);
                    let [_, _, w, h] = self.ui.node_box(l.id);
                    // Nothing to stop at: the marker of a list item is drawn beside the text, out of a box without height.
                    if w <= 0. || h <= 0. {
                        start += 1;
                        continue;
                    }
                    let g = lapis_edit::geometry::monospace(&[0xfffc], w as f32, h as f32, &[]);
                    let mut p = (*g.paragraphs[0]).clone();
                    p.start = start;
                    p.top = y - oy;
                    p.lines[0].x = x - ox;
                    paras.push(Arc::new(p));
                    start += 1;
                }
                start += 1;
            }
        }
        geometry.paragraphs = paras.into();
        geometry
    }
}
impl LapisCompositor {
    pub(super) fn publish_transform(&self, sid: u64, root: i64, content: i64) {
        let [x, y] = self.origin_of(root);
        let [_, _, w, h] = self.ui.node_box(root);
        let mut clip = Rect::new(x, y, w as f32, h as f32);
        let mut p = self.ui.parent(root);
        while p != 0 {
            let style = self.ui.style(p);
            if style.overflow_x != 0 || style.overflow_y != 0 {
                let [px, py] = self.origin_of(p);
                let [_, _, pw, ph] = self.ui.node_box(p);
                clip = clip.intersect(&Rect::new(px, py, pw as f32, ph as f32));
            }
            p = self.ui.parent(p);
        }
        let [x, y] = self.origin_of(content);
        let transform = FieldTransform {
            owner: root,
            to_window: Affine2::translate(x, y),
            clip,
            visible: clip.w > 0. && clip.h > 0.,
            ..Default::default()
        };
        let effects = {
            let mut t = self.edit.main.lock();
            t.set_transform(sid, transform);
            t.surface.take_effects()
        };
        run_effects(effects);
    }

    pub fn surface_layout(&mut self, sid: f64, root: f64, caret: f64, selection: f64, width: f64, hint: bool) {
        let _scope = self.enter_host();
        let root = root as i64;
        let sid = sid as u64;
        if !self.ui.valid(root) {
            return;
        }
        self.publish_transform(sid, root, root);
        let hint = if hint { self.edit.main.lock().editable(sid).map(|(_, c)| c.rev()) } else { None };
        if let Some(r) = self.edit.paint.lock().roots.get_mut(&sid) { r.hint = hint; }
        let same = self.ui.dirty().is_empty()
            || self.edit.laid.get(&sid).is_some_and(|at| !self.ui.changed_since(*at, root));
        if same
            && self
                .edit
                .paint
                .lock()
                .roots
                .get(&sid)
                .is_some_and(|r| {
                    !r.fragments.is_empty()
                        && r.layer.caretColor == caret as u32
                        && r.layer.selColor == selection as u32
                })
        {
            return;
        }
        let (on, off) = lapis_host::text_edit::blink_period().unwrap_or((500., 500.));
        let mut paint = Root {
            group: group_id(root as u32),
            hint,
            layer: EditLayerRec {
                caretColor: caret as u32,
                selColor: selection as u32,
                inactiveColor: selection as u32,
                caretW: width as f32,
                blinkOn: on as f32,
                blinkOff: off as f32,
                ..Default::default()
            },
            ..Default::default()
        };
        let tree = leaves(&self.ui, root, &self.edit.atoms);
        let mut geometry = self.surface_geometry(root, &tree, &mut paint);
        self.edit.laid.remove(&sid);
        {
            let mut t = self.edit.main.lock();
            let system_view = t.ios_view(sid).is_some();
            let Some((s, c)) = t.editable(sid) else {
                return;
            };
            if c.len() == geometry.text_len() && s.pending_leaves().next().is_none() {
                geometry.follow(c.geometry().map(|g| &**g), system_view);
                s.layout(c, geometry);
                self.edit.laid.insert(sid, self.ui.changes());
            }
        }
        self.edit.paint.lock().roots.insert(sid, paint);
    }
    pub fn surface_counters(&self) -> Vec<f64> {
        let source = self.edit.paint.lock();
        let c = &source.counters;
        vec![
            c.polls as f64,
            c.frames as f64,
            c.glyph_runs as f64,
            self.edit.main.lock().surface.queries.get() as f64,
            c.full_commits as f64,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::tree::EmbeddedFont;
    use crate::ui::style::{StyleProps, C_WS};

    fn poll_batch(h: &LapisCompositor, sid: f64) -> Option<SurfaceBatch> {
        h.edit.main.lock().editable(sid as u64).and_then(|(s, c)| s.poll(c))
    }

    /// A frame lays out again when an overlay follows the caret: what the document shows is the same then.
    #[test]
    fn geometry_is_made_again_only_for_a_change_inside_the_surface() {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let page = h.ui.create_element(1);
        h.root = page;
        let (root, overlay) = (h.ui.create_element(1), h.ui.create_element(2));
        h.ui.insert(page, root, 0);
        h.ui.insert(page, overlay, 0);
        let mut texts = vec![];
        for text in ["one", "two"] {
            let (p, n) = (h.ui.create_element(2), h.ui.create_text(utf16(text)));
            h.ui.insert(root, p, 0);
            h.ui.insert(p, n, 0);
            texts.push(n);
        }
        h.ui.layout(page, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        let shown = |h: &LapisCompositor| h.edit.main.lock().editable(sid as u64).unwrap().1.geometry().cloned().unwrap();
        let lay = |h: &mut LapisCompositor| {
            h.ui.layout(page, 400., 200.);
            h.surface_layout(sid, root as f64, 255., 255., 1., false);
            shown(h)
        };
        let first = lay(&mut h);
        assert!(!h.ui.dirty().is_empty());
        let moved = h.ui.create_text(utf16("menu"));
        h.ui.insert(overlay, moved, 0);
        assert!(Arc::ptr_eq(&first, &lay(&mut h)), "an overlay");
        h.ui.set_text(texts[1], utf16("twofold"));
        h.surface_commit(sid, root as f64, 0.);
        let second = lay(&mut h);
        assert_eq!(second.text_len(), first.text_len() + 4);
        h.ui.set_text(texts[1], utf16("twofolds"));
        h.surface_commit(sid, root as f64, 0.);
        assert_eq!(lay(&mut h).text_len(), first.text_len() + 5, "the node that changed last, again");
        let third = lay(&mut h);
        h.ui.clear_dirty();
        assert!(Arc::ptr_eq(&third, &lay(&mut h)), "a frame without changes");
        let p = h.ui.parent(texts[0]);
        h.ui.remove(p);
        h.surface_commit(sid, root as f64, 0.);
        assert_ne!(lay(&mut h).paragraphs.len(), third.paragraphs.len(), "a removed line");
    }

    /// "ab" [ "cd" on a background, with "e" of it in bold ] "fg": the selection of the middle is of the element with the background.
    #[test]
    fn a_part_with_a_background_has_its_own_selection() {
        use crate::ui::style::B_BG;
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let filled = StyleProps { mask: B_BG, bg: 0xff00_00ff, ..StyleProps::default() };
        let mut table = vec![-2.0, 2.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0];
        table.extend([0.0; 7]);
        table.extend(filled.fields());
        h.ui.register_styles(&table).unwrap();
        let (root, p, code, bold) = (h.ui.create_element(1), h.ui.create_element(2), h.ui.create_element(2), h.ui.create_element(2));
        h.root = root;
        h.ui.insert(root, p, 0);
        h.ui.set_style(code, 1);
        for (parent, text) in [(p, "ab"), (code, "cd"), (bold, "e")] {
            let n = h.ui.create_text(utf16(text));
            h.ui.insert(parent, n, 0);
        }
        h.ui.insert(code, bold, 0);
        h.ui.insert(p, code, 0);
        let n = h.ui.create_text(utf16("fg"));
        h.ui.insert(p, n, 0);
        h.ui.layout(root, 400., 200.);
        let tree = leaves(&h.ui, root, &h.edit.atoms);
        let mut paint = Root::default();
        h.surface_geometry(root, &tree, &mut paint);
        let of = |node: i64| group_id(node as u32);
        assert_eq!(paint.blocks.iter().map(|b| (b.group, b.start, b.end)).collect::<Vec<_>>(), [(of(p), 0, 2), (of(code), 2, 5), (of(p), 5, 8)]);
        // The part is measured from where it is.
        assert_eq!(paint.blocks[1].origin, h.origin_of(code));
    }

    /// The hint of an empty line stands where its text begins, with the caret in the margin beside it. In any other line, and as soon
    /// as the document goes on without T1, the caret is in the text.
    #[test]
    fn the_caret_stands_beside_a_hint_only_in_the_line_that_has_it() {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = h.ui.create_element(1);
        h.root = root;
        let texts = ["", "", "text"].map(|text| {
            let (p, n) = (h.ui.create_element(2), h.ui.create_text(utf16(text)));
            h.ui.insert(root, p, 0);
            h.ui.insert(p, n, 0);
            n
        });
        h.ui.layout(root, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        h.edit.main.lock().activate(sid as u64);
        let mut seq = 0;
        let mut caret = |h: &LapisCompositor| {
            seq += 1;
            h.edit.paint.lock().sample(seq).pop().map(|p| [p.layer.caretX, p.layer.caretY])
        };
        let to = |h: &LapisCompositor, leaf| {
            let at = Point { leaf, offset: 0 };
            let mut t = h.edit.main.lock();
            let (s, c) = t.editable(sid as u64).unwrap();
            assert!(s.select(c, 0, SurfaceSelection::Text { anchor: at, head: at }));
        };
        to(&h, texts[0]);
        h.surface_layout(sid, root as f64, 255., 255., 2., false);
        let [x, y] = caret(&h).unwrap();
        h.surface_layout(sid, root as f64, 255., 255., 2., true);
        assert_eq!(caret(&h), Some([x - 3., y]), "nothing but the hint has changed");
        assert_eq!(caret(&h), None, "a frame without changes does not start the blinking over");
        to(&h, texts[1]);
        let [second, below] = caret(&h).unwrap();
        assert!(second == x && below > y, "T1 has not said yet that the hint is here");
        h.surface_layout(sid, root as f64, 255., 255., 2., true);
        assert_eq!(caret(&h), Some([x - 3., below]));
        to(&h, texts[2]);
        h.surface_layout(sid, root as f64, 255., 255., 2., false);
        assert_eq!(caret(&h).unwrap()[0], x);
    }

    /// Lines in a nested page.
    fn nested(lines: usize) -> (LapisCompositor, i64, f64) {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let page = h.ui.create_element(1);
        h.root = page;
        let mut root = page;
        for _ in 0..8 {
            let inner = h.ui.create_element(1);
            let above = h.ui.create_element(1);
            h.ui.set_style_value(above, 1, 1, 3.);
            h.ui.insert(root, above, 0);
            h.ui.insert(root, inner, 0);
            root = inner;
        }
        for i in 0..lines {
            let (item, p) = (h.ui.create_element(1), h.ui.create_element(2));
            let n = h.ui.create_text(utf16(if i % 2 == 0 { "one line" } else { "two" }));
            h.ui.insert(root, item, 0);
            h.ui.insert(item, p, 0);
            h.ui.insert(p, n, 0);
        }
        h.ui.layout(page, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        (h, root, sid)
    }
    #[test]
    fn lines_are_where_their_nodes_are() {
        let (h, root, sid) = nested(20);
        let g = h.edit.main.lock().editable(sid as u64).unwrap().1.geometry().cloned().unwrap();
        let tree = leaves(&h.ui, root, &h.edit.atoms);
        assert_eq!(g.paragraphs.len(), 20);
        for (p, l) in g.paragraphs.iter().zip(&tree) {
            let at = h.origin_of(l.id)[1] - h.origin_of(root)[1];
            assert!((p.top - at).abs() < 0.01, "{} is not {at}", p.top);
        }
    }
    /// As the items of a list: each begins with a widget without a box, a little above the text.
    #[test]
    fn up_and_down_pass_what_has_no_box() {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = h.ui.create_element(1);
        h.root = root;
        let mut lines = vec![];
        for text in ["three", "", "three"] {
            let (item, marker, gap, p) = (h.ui.create_element(1), h.ui.create_element(1), h.ui.create_element(1), h.ui.create_element(2));
            let n = h.ui.create_text(utf16(text));
            h.ui.set_style_value(gap, 1, 1, 4.);
            h.ui.insert(root, item, 0);
            for child in [marker, gap, p] { h.ui.insert(item, child, 0); }
            h.ui.insert(p, n, 0);
            h.surface_atomic(marker as f64, true);
            lines.push(n);
        }
        h.ui.layout(root, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        let g = h.edit.main.lock().editable(sid as u64).unwrap().1.geometry().cloned().unwrap();
        // Each marker is one unit of the text, on a line of its own.
        let starts: Vec<u32> = g.paragraphs.iter().map(|p| p.start).collect();
        assert_eq!(starts, [2, 10, 13]);
        assert_eq!(g.vertical(15, Affinity::Downstream, None, -1).0, 10);
        assert_eq!(g.vertical(15, Affinity::Downstream, None, -2).0, 4);
        assert_eq!(g.vertical(4, Affinity::Downstream, None, 2).0, 15);
        assert_eq!(h.query_geometry(EditCommand { target: sid, flags: 2, anchor: 1., head: 0.5, ..Default::default() }).unwrap(), [lines[0] as f64, 0.]);
    }
    #[test]
    #[ignore = "benchmark: run by hand"]
    fn geometry_of_400_lines() {
        let (mut h, root, _) = nested(400);
        let tree = leaves(&h.ui, root, &h.edit.atoms);
        let mut times: Vec<_> = (0..50).map(|_| {
            let t = std::time::Instant::now();
            h.surface_geometry(root, &tree, &mut Root::default());
            t.elapsed()
        }).collect();
        times.sort();
        println!("400 lines: median {:?}", times[25]);
    }

    /// A break is an atom of the editor and a newline of the paragraph: what follows is on the next line.
    #[test]
    fn a_line_break_between_leaves_breaks_the_line() {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let (root, p) = (h.ui.create_element(1), h.ui.create_element(2));
        h.root = root;
        h.ui.insert(root, p, 0);
        let mut texts = vec![];
        for text in ["one", "\n", "", "\n", "two", "\n", ""] {
            let (span, n) = (h.ui.create_element(2), h.ui.create_text(utf16(text)));
            h.ui.insert(p, span, 0);
            h.ui.insert(span, n, 0);
            if text == "\n" { h.surface_atomic(span as f64, true); } else { texts.push(n); }
        }
        let wrap = StyleProps { mask2: C_WS, whitespace: 3 as _, ..StyleProps::default() };
        // One style, as `whitespace-pre-wrap` of a surface: no thresholds, one record.
        let mut table = vec![-2.0, 2.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0];
        table.extend([0.0; 7]);
        table.extend(wrap.fields());
        h.ui.register_styles(&table).unwrap();
        h.ui.set_style(root, 1);
        h.ui.layout(root, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        let top = |n: i64| h.query_geometry(EditCommand { target: sid, flags: 0, anchor: n as f64, start: 0., ..Default::default() }).unwrap();
        let rows: Vec<_> = texts.iter().map(|n| top(*n)).collect();
        assert!(rows.windows(2).all(|w| w[1][1] >= w[0][1] + w[0][3]), "each on a line of its own: {rows:?}");
        assert!(rows.iter().all(|r| r[0] == rows[0][0]), "{rows:?}");
    }

    #[test]
    fn attachment_tree_geometry_and_reconciliation() {
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = h.ui.create_element(1);
        h.root = root;
        let mut nodes = vec![];
        for text in ["hello", "uneditable", "世界"] {
            let p = h.ui.create_element(2);
            let n = h.ui.create_text(utf16(text));
            h.ui.insert(root, p, 0);
            h.ui.insert(p, n, 0);
            nodes.push((p, n));
        }
        let atom = nodes[1].0;
        let first = nodes[0].1;
        let last = nodes[2].1;
        h.surface_atomic(atom as f64, true);
        h.ui.layout(root, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        assert_ne!(sid, 0.);
        h.surface_focus(sid, true);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        let r = h.query_geometry(EditCommand { target: sid, flags: 1, anchor: first as f64, end: 5., ..Default::default() }).unwrap();
        assert_eq!(r.len(), 4);
        assert!(r[2] > 0. && r[3] > 0.);
        assert_eq!(h.query_geometry(EditCommand { target: sid, flags: 2, anchor: r[0], head: r[1] + 1., ..Default::default() }).unwrap(), [first as f64, 0.]);
        assert!(h.surface_select_at(sid, r[0] + 1., r[1] + 1., 2., false));
        h.edit.main.lock().editable(sid as u64).unwrap().0.can_undo = true;
        assert_ne!(
            h.edit.main.lock().menu_state(false) & lapis_edit::surface::MENU_UNDO,
            0
        );
        let rect = h.query_geometry(EditCommand { target: sid, flags: 0, anchor: last as f64, start: 1., ..Default::default() }).unwrap();
        assert_eq!(rect.len(), 4);
        assert!(rect[1] > r[1]);
        assert!(h.surface_select(sid, 0., last as f64, 1., first as f64, 0.));
        assert!(h.surface_key(sid, "Backspace", "Backspace", 0.));
        let poll = || h.edit.main.lock().editable(sid as u64).unwrap().0.rev();
        assert_eq!(poll(), 0);
        let b = poll_batch(&h, sid).unwrap();
        assert_eq!(b.selection, SurfaceSelection::Text {
            anchor: Point { leaf: last, offset: 1 }, head: Point { leaf: first, offset: 0 }
        });
        assert!(matches!(b.intents[0].1, Intent::BeforeInput { input_type: "deleteContentBackward", .. }));
        assert!(h.surface_select(sid, 0., atom as f64, 0., 0., 0.));
        h.surface_ime(sid, 1., "x", 0., 0., -1., -1.);
        assert!(poll_batch(&h, sid).unwrap().mutations.is_empty());
        assert!(h.surface_select(sid, 0., first as f64, 5., first as f64, 5.));
        h.edit.main.lock().editable(sid as u64).unwrap().0.rules.pairs.insert(utf16("「"), utf16("」"));
        h.surface_ime(sid, 1., "「", 0., 0., -1., -1.);
        let b = poll_batch(&h, sid).unwrap();
        assert_eq!(b.rev, 1);
        assert!(matches!(b.selection, SurfaceSelection::Text { head: Point { offset: 6, .. }, .. }));
        assert_eq!(b.mutations[0].insert, utf16("「」"));
        assert_eq!(b.mutations[0].seq, 0);
        h.ui.set_text(first, utf16("hello「」"));
        assert!(h.surface_commit(sid, root as f64, 1.));
        assert!(poll_batch(&h, sid).is_none());
        h.surface_close(sid);
        assert!(!h.surface_key(sid, "a", "KeyA", 0.));
    }

    /// Typing into the first span of a mixed paragraph (regular + bold + code + an inline atom) re-flows the
    /// whole paragraph on T0 in the same frame: the spans and the atom after it move right by the growth and land
    /// within 0.5 px of where T1's next layout puts them; no shaping context is built per key.
    #[test]
    fn t0_reflows_the_dirty_paragraph_so_later_spans_move_with_the_edit() {
        use crate::compositor::editable::{advance, reflow, Shaper, Step};
        use std::collections::HashMap;
        use crate::ui::inline::K_TEXT_EL;
        use crate::ui::style::{StyleProps, B_FONT, B_WEIGHT};
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let rows = [
            StyleProps { mask: B_WEIGHT, weight: 700, ..StyleProps::default() },
            StyleProps { mask: B_FONT, font_size: 13.0, line_height: 24.0, ..StyleProps::default() },
            StyleProps { mask: crate::ui::style::B_W | crate::ui::style::B_H, w_mode: crate::ui::tree::SIZE_FIXED as u8, w: 12.0,
                h_mode: crate::ui::tree::SIZE_FIXED as u8, h: 12.0, ..StyleProps::default() },
        ];
        let mut table = vec![-2.0, (rows.len() + 1) as f64, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0];
        table.extend(std::iter::repeat_n(1.0, rows.len()));
        for r in &rows {
            table.extend([0.0; 7]);
            table.extend(r.fields());
        }
        h.ui.register_styles(&table).unwrap();
        let root = h.ui.create_element(1);
        h.root = root;
        let p = h.ui.create_element(K_TEXT_EL as i32);
        h.ui.insert(root, p, 0);
        let span = |h: &mut LapisCompositor, style: i32, text: &str| {
            let s = h.ui.create_element(K_TEXT_EL as i32);
            h.ui.set_style(s, style);
            h.ui.insert(p, s, 0);
            let t = h.ui.create_text(utf16(text));
            h.ui.insert(s, t, 0);
            t
        };
        let regular = h.ui.create_text(utf16("普通"));
        h.ui.insert(p, regular, 0);
        let bold = span(&mut h, 1, "加粗");
        let code = span(&mut h, 2, "code");
        let atom = h.ui.create_element(1);
        h.ui.set_style(atom, 3);
        h.ui.insert(p, atom, 0);
        h.surface_atomic(atom as f64, true);
        h.ui.layout(root, 400., 200.);
        let sid = h.surface_open(root as f64, false);
        h.surface_focus(sid, true);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        // window x of a span's first glyph: its node's origin + its fragment's x
        let fragment_x = |h: &LapisCompositor, node: i64| h.edit.paint.lock().roots[&(sid as u64)].fragments[&node].x;
        let origins: HashMap<i64, f64> = [bold, code].map(|n| (n, h.anchored_at(n as f64, 0.))).into();
        let before: HashMap<i64, f64> = [bold, code].map(|n| (n, origins[&n] + fragment_x(&h, n))).into();
        let atom0 = h.ui.node_box(atom)[0] as f32;
        // type at the end of the regular span: Main edits, T0 samples the paint and re-flows the paragraph
        assert!(h.surface_select(sid, 0., regular as f64, 2., regular as f64, 2.));
        h.surface_ime(sid, 1., "文字", 0., 0., -1., -1.);
        let paint = h.edit.paint.lock().sample(7).into_iter().find(|p| !p.paragraphs.is_empty()).expect("the dirty paragraph");
        let (mut shaper, mut moved, mut shaped) = (Shaper::new(), HashMap::new(), HashMap::new());
        for runs in paint.paragraphs {
            reflow(runs, |id, step| match step {
                Step::Shape(f, units) => {
                    shaped.insert(id, f.x);
                    Some(advance(&mut shaper, f, units))
                }
                Step::Place(x) => {
                    moved.insert(id, x);
                    None
                }
            });
        }
        let gid = |n: i64| crate::ui::scene::group_id(n as u32);
        assert!(shaped.contains_key(&gid(regular)), "the edited span is re-shaped");
        // T1's layout of the committed text: where the later spans and the atom really go
        h.ui.set_text(regular, utf16("普通文字"));
        assert!(h.surface_commit(sid, root as f64, 1.));
        h.ui.layout(root, 400., 200.);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        for node in [bold, code] {
            let t0 = origins[&node] + shaped[&gid(node)];
            let t1 = h.anchored_at(node as f64, 0.) + fragment_x(&h, node);
            assert!(t0 > before[&node] + 1.0, "span {node} moved right: {} -> {t0}", before[&node]);
            assert!((t0 - t1).abs() <= 0.5, "span {node}: T0 {t0} vs T1 {t1}");
        }
        let t1_atom = h.ui.node_box(atom)[0] as f32;
        assert!(moved[&gid(atom)] > atom0 + 1.0, "the atom moved right");
        assert!((moved[&gid(atom)] - t1_atom).abs() <= 0.5, "atom: T0 {} vs T1 {t1_atom}", moved[&gid(atom)]);
        assert_eq!(h.edit.paint.lock().counters.shapers, 0, "this test shaped with its own context");
    }

    #[test]
    fn scroll_ancestor_clips_surface_and_blur_finishes_preedit() {
        use crate::ui::style::{SV_OVERFLOWY, SV_TY};
        let mut h = LapisCompositor::new();
        h.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let viewport = h.ui.create_element(1);
        h.root = viewport;
        let root = h.ui.create_element(2);
        let text = h.ui.create_text(utf16("hello"));
        h.ui.insert(viewport, root, 0);
        h.ui.insert(root, text, 0);
        h.ui.set_style_value(viewport, SV_OVERFLOWY, 1, 1.);
        h.ui.set_style_value(root, SV_TY, 1, -5.);
        h.ui.layout(viewport, 100., 40.);
        let sid = h.surface_open(root as f64, false);
        h.surface_focus(sid, true);
        h.surface_layout(sid, root as f64, 255., 255., 1., false);
        let clip = h.edit.main.lock().surface.transform.clip;
        assert_eq!(clip.y, 0.);
        assert!(clip.h > 0. && clip.h < h.ui.node_box(root)[3] as f32);
        h.surface_ime(sid, 0., "ni", 2., 2., -1., -1.);
        assert!(h.edit.main.lock().has_marked_text());
        h.surface_focus(sid, false);
        let mut main = h.edit.main.lock();
        assert_eq!(main.surface.active, 0);
        assert!(!main.editable(sid as u64).unwrap().1.has_marked_text());
    }

    #[test]
    fn clipboard_commands_preserve_selection_and_delegate_changes() {
        let mut h = LapisCompositor::new();
        let root = h.ui.create_element(1);
        let leaf = h.ui.create_text(utf16("甲👩‍💻乙"));
        h.ui.insert(root, leaf, 0);
        let sid = h.surface_open(root as f64, false);
        h.surface_focus(sid, true);
        assert!(h.surface_select(sid, 0., leaf as f64, 6., leaf as f64, 1.));
        let mods = if cfg!(target_vendor = "apple") {
            8.
        } else {
            2.
        };
        for key in ["c", "x", "v"] {
            assert!(h.surface_key(sid, key, "", mods));
            assert_eq!(h.clipboard_read_text(), "👩‍💻");
        }
        let batch = poll_batch(&h, sid).unwrap();
        assert!(batch.mutations.is_empty());
        assert_eq!(batch.intents.len(), 2);
        assert!(matches!(batch.intents[0].1, Intent::BeforeInput { input_type: "deleteByCut", .. }));
        let (1, Intent::Paste(items)) = &batch.intents[1] else { panic!("missing paste") };
        assert_eq!(items[0].data, "👩‍💻");
        assert_eq!(batch.selection, SurfaceSelection::Text {
            anchor: Point { leaf, offset: 6 }, head: Point { leaf, offset: 1 }
        });
        h.surface_close(sid);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_native_router_and_preedit_use_surface_rules() {
        use lapis_host::{linux::TextInputSim, session};
        let owner = Arc::new(session::WindowHostEndpoint::default());
        session::with(&owner, || {
            let main = Arc::new(parking_lot::Mutex::new(MainEditState::new()));
            let mut rules = Rules::default();
            rules.keys.insert(("a".into(), 0), false);
            // Paste without format: bound as `v`, and Shift makes the keyboard say `V`.
            rules.keys.insert(("v".into(), 3), false);
            rules.keys.insert(("v".into(), 2), false);
            rules.pairs.insert(utf16("["), utf16("]"));
            let sid = {
                let mut t = main.lock();
                let id = t
                    .open_surface(
                        vec![Leaf {
                            id: 7,
                            block: 8,
                            text: Some(vec![]),
                            line_break: false,
                        }],
                        rules,
                    )
                    .unwrap();
                t.activate(id);
                id
            };
            lapis_host::text_edit::set_handler(Some(Arc::new(
                super::super::edit::SurfaceTextInput { main: main.clone() },
            )));
            // The window tier adds an XTEST round trip before the deterministic
            // Wayland protocol sequence. It requires an X server and xdotool.
            if std::env::var_os("LAPIS_EDITABLE_WINDOW").is_some() {
                use lapis_host::linux::{RawSurface, Window};
                use std::time::{Duration, Instant};
                let w = Window::open(200, 100, 0xffffffff).expect("open Linux window");
                let Some(RawSurface::X11 { window, .. }) = w.raw() else {
                    panic!("expected X11 window")
                };
                let deadline = Instant::now() + Duration::from_secs(10);
                while !w.visible() {
                    assert!(Instant::now() < deadline);
                    std::thread::sleep(Duration::from_millis(10))
                }
                assert!(w.present(&vec![0xffffffff; 200 * 100], 200, 100));
                assert!(std::process::Command::new("xdotool")
                    .args([
                        "windowfocus",
                        "--sync",
                        &window.to_string(),
                        "key",
                        "b",
                        "BackSpace"
                    ])
                    .status()
                    .unwrap()
                    .success());
                loop {
                    let mut t = main.lock();
                    let (s, c) = t.editable(sid).unwrap();
                    if s.rev() == 2 {
                        assert_eq!(c.text_string(), "");
                        let b = s.poll(c).unwrap();
                        assert_eq!(b.mutations[0].insert, utf16("b"));
                        assert_eq!(b.mutations[1].range, 0..1);
                        break;
                    }
                    drop(t);
                    assert!(Instant::now() < deadline, "no XTEST text edits");
                    std::thread::sleep(Duration::from_millis(10))
                }
                w.close();
            }
            let sim = TextInputSim::install();
            // The app has handled what it was sent (kind 29: later keys wait for this).
            let handled = || {
                let last = lapis_host::linux::drain_inputs().into_iter().rfind(|e| e.kind == 29).expect("a key for the app");
                lapis_host::text_edit::answer(last.a as u64);
            };
            sim.key('a' as u32, 0);
            sim.key('[' as u32, 0);
            assert_eq!(main.lock().editable(sid).unwrap().1.text_string(), "", "the app may move the focus for `a`");
            handled();
            sim.ime_done(Some(("ni", 2, 2)), None, None);
            assert_eq!(main.lock().marked_range(), (1, 2));
            sim.ime_done(None, Some("你"), None);
            sim.key('z' as u32, 2);
            handled();
            sim.key('V' as u32, 3);
            handled();
            // Caps Lock alone: `V` too, and still the paste with the format.
            sim.key('V' as u32, 2);
            handled();
            // A Russian layout: Ctrl with the key at B is the document's Ctrl+B, and the app still reads its own letter.
            sim.key_at('и', 'b', 2);
            handled();
            sim.key(0x110000, 0);
            lapis_host::text_edit::set_handler(None);
            let mut t = main.lock();
            let (s, c) = t.editable(sid).unwrap();
            assert_eq!(c.text_string(), "[你]");
            let b = s.poll(c).unwrap();
            assert!(
                matches!(b.intents.as_slice(),[(_,Intent::Key{key,..}),(_,Intent::Key{mods:2,code:latin,..}),(_,Intent::Key{mods:3,..}),(_,Intent::Key{mods:2,..}),(_,Intent::Key{key:ru,code,..}),(_,Intent::BeforeInput{input_type:"insertParagraph",..})] if key=="a" && latin.is_empty() && ru=="и" && code=="KeyB")
            );
        });
    }
}
