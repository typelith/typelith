//! Apply owned, typed frame commits without aliasing producer memory.
#![forbid(unsafe_code)]
use super::*;
use crate::transport::{frame::FrameOp, tx::{FrameCommit, FrameResource}};

impl Comp {
    pub(super) fn apply(&mut self, frame: FrameCommit) {
        assert_eq!(frame.base_seq, self.applied_seq, "lapis: stale frame baseline");
        assert_eq!(frame.commit_seq, frame.base_seq + 1, "lapis: skipped frame");
        self.applied_seq = frame.commit_seq;
        self.values.seq = frame.commit_seq as u32;
        self.pre_delay = (0, 0.);
        for h in &frame.seg.values {
            self.value_high.insert(h.raw() as u32, (h.raw() >> 32) as u32);
        }
        let mut resources = frame.resources.into_iter();
        // By the low half: a reused slot sends its whole handle, and a list may mount thousands at once.
        let highs: std::collections::HashMap<u32, u32> = frame.seg.handles.iter().map(|h| (h.raw() as u32, (h.raw() >> 32) as u32)).collect();
        for op in frame.seg.ops() {
            if let FrameOp::Create(id) = op {
                self.create(id);
                if let Some(&high) = highs.get(&id) {
                    self.node_high.insert(self.lookup(id), high);
                }
            } else {
                self.command(op, &mut resources);
            }
        }
        assert_eq!(resources.len(), 0, "lapis: unused frame resource");
        self.values.applied();
    }

    /// Events of the value table (ValueEnd, ValueFault, ValueChange) go into the event queue.
    pub(super) fn flush_value_events(&mut self) {
        for e in std::mem::take(&mut self.values.events) {
            self.emit(e.kind, e.id, e.a, e.b);
        }
    }

    /// Write bound values as resting channel values (overriding Animate, style transitions and SetBox opacity on the channel; Loop / Keyframes tracks still add on top).
    /// Nothing is written when neither the value changed nor another command touched the channel.
    pub(super) fn apply_bindings(&mut self) {
        let mut any_changed = false;
        for i in 0..self.values.binds.len() {
            let b = self.values.binds[i];
            let (v, changed) = self.values.bound(&b);
            let node = &mut self.nodes[b.node as usize];
            if (node.flags & LIVE) == 0 {
                continue;
            }
            if changed {
                any_changed = true;
            }
            if b.prop >= BindProp::ColorBase {
                let g = b.prop - BindProp::ColorBase;
                let c = v as u32;
                if changed || node.color_field(g) != c || node.paint.is_some() {
                    node.set_color(g, c, None, 0.0);
                    any_changed = true;
                }
                continue;
            }
            if b.prop == Prop::ScrollX || b.prop == Prop::ScrollY {
                // The shared value stays logical. Only its current writer presents stretch.
                if (node.flags & SCROLL) == 0 {
                    continue;
                }
                let k = (b.prop - Prop::ScrollX) as usize;
                if !matches!(self.values.writer_of_slot(b.slot), Writer::User { source, .. } if source == b.node) {
                    node.scroll.as_mut().unwrap().axes[k] = Default::default();
                }
                let v = node.clamp_axis(k, v) + node.stretch(k);
                if changed || node.active(b.prop) || node.value(b.prop).to_bits() != v.to_bits() {
                    node.rest(&mut self.anim_pool, b.prop, v);
                    any_changed = true;
                }
                continue;
            }
            // Opacity is clamped to [0, 1]; others to a finite range (±Infinity is written as such and clamped by the property).
            let v = if b.prop == Prop::Opacity { fmax(0.0, fmin(1.0, v)) } else { fmax(-1e9, fmin(1e9, v)) };
            if changed || node.active(b.prop) || node.value(b.prop).to_bits() != v.to_bits() {
                node.rest(&mut self.anim_pool, b.prop, v);
                any_changed = true;
            }
        }
        if any_changed {
            self.dirty = true;
        }
    }

    /// Tests and tools: a value in the value table (NaN when absent).
    pub fn debug_value(&self, vid: u32) -> f64 {
        self.values.value(vid).unwrap_or(f64::NAN)
    }

    fn command(&mut self, op: FrameOp<'_>, resources: &mut std::vec::IntoIter<FrameResource>) {
        if let FrameOp::Delay(r) = &op {
            self.pre_delay = (r.id, r.delay.max(0.) as f64);
            return;
        }
        let id = op.id();
        self.cur_delay = if self.pre_delay.0 == id && id != 0 { self.pre_delay.1 } else { 0.0 };
        self.pre_delay = (0, 0.);
        match op {
            FrameOp::ExitLease(r) => {
                self.leases.retain(|lease| lease.id != r.id);
                if r.ticket != 0 { self.leases.push(r); }
            }
            FrameOp::Delay(_) => unreachable!(),
            FrameOp::Detach(_) => {
                let n = self.lookup(id);
                if n != 0 {
                    self.detach(n);
                    self.parked.insert(n, self.applied_seq);
                }
            }
            FrameOp::ValueCreate(r) => {
                self.values.create(id, r.flags, r.value);
            }
            FrameOp::ValueSet(r) => {
                self.values.set(id, r.value, r.flags);
            }
            FrameOp::ValueSubscribe(r) => self.values.subscribe(id, r.flags & 1 != 0),
            FrameOp::ValueAnimate(r) => self.values.animate(&r),
            FrameOp::ValueKeyframes(r, k) => self.values.keyframes(&r, k),
            FrameOp::ValueStop(_) => self.values.stop(id),
            FrameOp::ValueRelease(_) => self.values.release(id),
            FrameOp::UploadProgram(_) => {
                let Some(FrameResource::Program(program)) = resources.next() else { unreachable!() };
                match program {
                    Some(prog) => self.values.upload(id, prog),
                    None => self.emit(CompositorEventKind::ValueFault, id, -1.0, 1.0),
                }
            }
            FrameOp::ValueDerive(r, ids) => {
                let count = r.nIn.saturating_add(r.nOut);
                let ok = r.nIn <= crate::wire::VM_MAX_IN && r.nOut <= crate::wire::VM_MAX_OUT && ids.len() == count as usize
                    && self.values.derive(r.prog, r.nIn, r.nOut, ids);
                if !ok {
                    self.emit(CompositorEventKind::ValueFault, id, -1.0, 2.0);
                }
            }
            FrameOp::ValueBuiltin(r) => {
                if !self.values.builtin(&r) {
                    self.emit(CompositorEventKind::ValueFault, id, -1.0, 2.0);
                }
            }
            FrameOp::ValueBind(r) => {
                let n = self.lookup(id);
                // Translation, scale, opacity, rotation and six colors; scroll offsets ScrollX / ScrollY (two-way);
                // path trim and dash offset (StrokeStart / StrokeEnd / DashOffset), with Fill / Stroke among the colors.
                let ok = matches!(r.prop, Prop::X | Prop::Y | Prop::ScaleX | Prop::ScaleY | Prop::Opacity | Prop::Rotate | Prop::ScrollX | Prop::ScrollY)
                    || matches!(r.prop, Prop::StrokeStart | Prop::StrokeEnd | Prop::DashOffset)
                    || (r.prop >= BindProp::ColorBase && r.prop < BindProp::ColorBase + COLOR_GROUPS);
                if n != 0 && ok {
                    if matches!(r.prop, Prop::ScrollX | Prop::ScrollY) && self.values.bound_vid(n, r.prop) != r.vid {
                        self.invalidate_scroll(n);
                    } else if r.vid == 0 && matches!(r.prop, Prop::X | Prop::Y) && self.values.bound_vid(n, r.prop) != 0 && !self.nodes[n as usize].active(r.prop) {
                        // The layout box has the translation of the style. An animation that begins with this commit goes on.
                        self.nodes[n as usize].rest(&mut self.anim_pool, r.prop, 0.);
                    }
                    self.values.bind(n, r.prop, r.vid);
                }
            }
            FrameOp::BindGesture(r, snaps) => {
                // Gesture binding. Kind 0 removes all gestures of this group.

                let n = self.lookup(id);
                if n == 0 {
                    return;
                }
                if r.kind == GestureKind::Remove {
                    self.gestures.remove(&mut self.values, n, 0);
                } else if r.kind == GestureKind::Drag || r.kind == GestureKind::Pinch {
                    let snaps = &snaps[..snaps.len().min(64)];
                    self.gestures.bind(&mut self.values, n, GestureBinding::from_rec(&r, snaps));
                    if r.flags & GestureFlag::Drawer != 0 {
                        let node = &self.nodes[n as usize];
                        self.gestures.drawer_size(n, [node.fw(), node.fh()]);
                    }
                }
                self.flush_gestures();
            }
            FrameOp::GestureCtl(r) => {
                let n = self.lookup(id);
                if n != 0 {
                    self.gestures.ctl(&mut self.values, n, r.action, r.press);
                    self.flush_gestures();
                }
            }
            FrameOp::SetRoot(_) => self.root = self.lookup(id),
            FrameOp::Create(_) => unreachable!("handled with the frame handle table"),
            FrameOp::Insert(_, parent, before) => self.insert(id, parent, before),
            FrameOp::Remove(r) => self.remove(&r),
            FrameOp::SetBox(r) => self.set_box(&r),
            FrameOp::SetPaint(r) => self.set_paint(&r),
            FrameOp::SetGlyphs(r, g) => {
                self.set_glyphs(&r, g);
            }
            #[cfg(lapis_text)]
            FrameOp::SetTextRun(r, g) => {
                self.set_text_run(&r, g);
            }
            FrameOp::Animate(r) => self.animate(&r),
            FrameOp::Loop(r, k) => {
                self.set_loop(&r, k);
            }
            FrameOp::AnimateColor(r) => self.animate_color(&r),
            FrameOp::Keyframes(r, k) => {
                self.set_keyframes(&r, k);
            }
            FrameOp::UploadImage(_) => {
                let Some(FrameResource::Image(upload)) = resources.next() else { unreachable!() };
                self.images.upload_owned(upload);
            }
            FrameOp::ReleaseImage(_) => self.images.unref(id),
            FrameOp::SetImage(r) => {
                let n = self.lookup(id);
                if n == 0 {
                    return;
                }

                let node = &mut self.nodes[n as usize];
                let old = node.image.as_ref().map_or(0, |b| b.image);
                if old != r.image {
                    if r.image != 0 {
                        self.images.add_ref(r.image);
                    }
                    if old != 0 {
                        self.images.unref(old);
                    }
                }
                // Keep no block without an image (drawing only checks image ≠ 0; the next SetImage rewrites the whole geometry).
                node.image = if r.image == 0 {
                    None
                } else {
                    Some(Box::new(ImageBlock { image: r.image, dx: r.dx, dy: r.dy, dw: r.dw, dh: r.dh, cx0: r.cx0, cy0: r.cy0, cx1: r.cx1, cy1: r.cy1 }))
                };
            }
            FrameOp::Anchor(r) => {
                let n = self.lookup(id);
                if n == 0 {
                    return;
                }

                let node = &mut self.nodes[n as usize];
                if r.anchor == 0 && node.anchor.as_ref().is_none_or(|a| a.sticky.is_none()) {
                    node.anchor = None;
                    return;
                }
                let a = node.anchor.get_or_insert_with(Default::default);
                a.anchor = r.anchor;
                a.mode = r.mode;
                a.gap = r.gap;
                a.pad = r.pad;
                a.rect = r.rect;
                a.reported = None;
            }
            FrameOp::Sticky(r) => {
                let n = self.lookup(id);
                if n == 0 { return; }

                let node = &mut self.nodes[n as usize];
                if r.scroll == 0 {
                    if let Some(a) = node.anchor.as_mut() {
                        a.sticky = None;
                        if a.anchor == 0 { node.anchor = None; }
                    }
                } else {
                    node.anchor.get_or_insert_with(Default::default).sticky = Some(r);
                }
            }
            FrameOp::Scrollable(r) => {
                let n = self.lookup(id);
                if n == 0 {
                    return;
                }

                if r.flags & ScrollFlag::Disabled != 0 {
                    self.invalidate_scroll(n);
                    let node = &mut self.nodes[n as usize];
                    node.flags &= !SCROLL;
                    node.rest(&mut self.anim_pool, Prop::ScrollX, 0.0);
                    node.rest(&mut self.anim_pool, Prop::ScrollY, 0.0);
                    node.scroll = None;
                    return;
                }
                let node = &mut self.nodes[n as usize];
                node.flags |= SCROLL;
                let s = node.scroll.get_or_insert_with(ScrollBlock::new);
                s.content_w = r.contentW;
                s.content_h = r.contentH;
                s.friction = if r.friction as f64 > 0.0 { r.friction as f64 } else { DEFAULT_FRICTION };
                s.lock = r.flags;
                node.clamp_scroll(&mut self.anim_pool);
                self.mark(n);
            }
            FrameOp::UploadIcons(_) => {
                let Some(FrameResource::Icons(icons)) = resources.next() else { unreachable!() };
                self.atlas.set_icons(icons.data.clone(), icons.offsets.clone());
            }
            FrameOp::UploadFont(_) => {
                let Some(FrameResource::Font(font)) = resources.next() else { unreachable!() };
                self.atlas.set_mono(font);
                // Mono glyphs previously drawn into the atlas by falling back to lith-sans are stale.
                self.atlas_reset();
            }
            FrameOp::InlinePaint(_, shapes) => {
                let n = self.lookup(id);
                if n == 0 {
                    return;
                }
                self.inline.set(n, shapes);
            }
            FrameOp::EditLayer(r, rects) => {
                let n = self.lookup(id);
                if n == 0 {
                    return;
                }
                self.edit.set(n, &r, rects, self.now);
            }
            FrameOp::UploadPath(_) => {
                let Some(FrameResource::Path(path)) = resources.next() else { unreachable!() };
                if !cfg!(feature = "vector") {
                    crate::path_node::unsupported("UploadPath");
                } else {
                    self.paths.insert(id, path);
                }
            }
            FrameOp::ReleasePath(_) => {
                self.paths.remove(&id);
            }
            FrameOp::SetPath(r, dash) => {
                if !cfg!(feature = "vector") {
                    crate::path_node::unsupported("SetPath");
                    return;
                }

                self.set_path(&r, dash);
            }
            FrameOp::UploadGradient(_, _) => {
                let Some(FrameResource::Gradient(gradient)) = resources.next() else { unreachable!() };
                if let Some(gradient) = gradient {
                    self.gradients.insert(id, gradient);
                }
            }
            FrameOp::ReleaseGradient(_) => {
                self.gradients.remove(&id);
            }
            FrameOp::SetClip(r) => {
                if !cfg!(feature = "vector") {
                    crate::path_node::unsupported("SetClip");
                    return;
                }

                let n = self.lookup(r.id);
                if n == 0 {
                    return;
                }
                let node = &mut self.nodes[n as usize];
                let path = if r.path == 0 {
                    None
                } else {
                    self.paths.get(&r.path).cloned().or_else(|| node.clip_path.as_ref().filter(|b| b.path_id == r.path).map(|b| b.path.clone()))
                };
                let m = [r.m0, r.m1, r.m2, r.m3, r.m4, r.m5];
                let evenodd = r.flags & PathFlag::EvenOdd != 0;
                node.clip_path = match path {
                    Some(pd) => match node.clip_path.take() {
                        Some(mut b) if b.path_id == r.path => {
                            b.evenodd = evenodd;
                            b.m = m;
                            Some(b)
                        }
                        _ => Some(Box::new(ClipBlock::new(r.path, pd, evenodd, m))),
                    },
                    None => None,
                };
                self.mark(n);
            }
            #[cfg(not(lapis_text))]
            FrameOp::SetTextRun(_, _) => {}
        }
    }

    /// The group's path (SetPath). Colors transition by the Colors bit of anim (as SetPaint); channels marked KeepStart / KeepEnd / KeepDash are left alone.
    pub(super) fn set_path(&mut self, r: &SetPathRec, dash: &[f32]) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let d = self.cur_delay;
        let pool = &mut self.anim_pool;
        let node = &mut self.nodes[n as usize];
        // When the path id is no longer in the table (the UI worker sent ReleasePath), the same path the group still holds is used.
        let path = if r.path == 0 {
            None
        } else {
            self.paths.get(&r.path).cloned().or_else(|| node.path.as_ref().filter(|b| b.path_id == r.path).and_then(|b| b.path.clone()))
        };
        if r.path == 0 {
            // Draw nothing: drop the block (trim channels return to resting values).
            node.path = None;
            for p in [Prop::StrokeStart, Prop::StrokeEnd, Prop::DashOffset] {
                if let Some(b) = node.anim.as_mut() {
                    b.remove(p);
                }
            }
            if let Some(pb) = node.paint.as_mut() {
                pb.targets[G_FILL as usize] = 0;
                pb.targets[G_STROKE as usize] = 0;
            }
            self.mark(n);
            return;
        }
        let first = node.path.as_ref().is_none_or(|b| b.path_id == 0);
        node.path.get_or_insert_with(Default::default).set(r, path, dash);
        let m = plain_motion(r.motion);
        let mc = if !first && m.kind != MotionKind::None && (r.anim & PaintAnim::Colors) != 0 { Some(&m) } else { None };
        // Gradient (fill / stroke = gradient id << 8 | opacity): the color channel keeps only opacity (no transition); the group holds its own gradient.
        let grads = &self.gradients;
        let pick = |flag: u32, v: u32, old: Option<std::sync::Arc<lapis_path::paint::Gradient>>| {
            if r.flags & flag == 0 {
                return None;
            }
            grads.get(&(v >> 8)).cloned().or(old)
        };
        let pb = node.path.as_mut().unwrap();
        let (old_f, old_s) = (pb.fill_grad.take(), pb.stroke_grad.take());
        pb.fill_grad = pick(PathFlag::FillGradient, r.fill, old_f);
        pb.stroke_grad = pick(PathFlag::StrokeGradient, r.stroke, old_s);
        let (fg, sg) = (pb.fill_grad.is_some(), pb.stroke_grad.is_some());
        if r.flags & PathFlag::FillGradient != 0 {
            node.set_color(G_FILL, if fg { r.fill & 255 } else { 0 }, None, d);
        } else {
            node.set_color(G_FILL, r.fill, mc, d);
        }
        if r.flags & PathFlag::StrokeGradient != 0 {
            node.set_color(G_STROKE, if sg { r.stroke & 255 } else { 0 }, None, d);
        } else {
            node.set_color(G_STROKE, r.stroke, mc, d);
        }
        for (p, v, keep) in [(Prop::StrokeStart, r.start, PathFlag::KeepStart), (Prop::StrokeEnd, r.end, PathFlag::KeepEnd), (Prop::DashOffset, r.dashOffset, PathFlag::KeepDash)] {
            if (r.flags & keep) == 0 && (node.active(p) || node.value(p).to_bits() != (v as f64).to_bits()) {
                node.rest(pool, p, v as f64);
            }
        }
        self.mark(n);
    }

    pub(super) fn lookup(&self, id: u32) -> u32 {
        let slot = id & 0xffffff;
        if slot == 0 || slot >= self.max_slots {
            return 0;
        }
        let n = self.slot_map[slot as usize];
        if n == 0 || self.nodes[n as usize].id != id {
            return 0;
        }
        n
    }

    pub(super) fn create(&mut self, id: u32) {
        let slot = id & 0xffffff;
        if slot == 0 || slot >= self.max_slots {
            return;
        }
        let old = self.slot_map[slot as usize];
        if old != 0 {
            self.destroy(old);
        }
        let n = match self.free_nodes.pop() {
            Some(n) => n,
            None => {
                self.nodes.push(Node::default());
                (self.nodes.len() - 1) as u32
            }
        };
        self.nodes[n as usize] = Node::new(id);
        self.slot_map[slot as usize] = n;
    }

    pub(super) fn insert(&mut self, id: u32, parent: u32, before: u32) {
        let n = self.lookup(id);
        let p = self.lookup(parent);
        if n == 0 || p == 0 || n == p {
            return;
        }
        let mut a = p;
        while a != 0 {
            if a == n {
                return;
            }
            a = self.nodes[a as usize].parent;
        }
        let b = self.lookup(before);
        // Validate before detaching. An invalid anchor cannot turn an insert
        // into an append or orphan the node from its original parent.
        if before != 0 && (b == 0 || b == n || self.nodes[b as usize].parent != p) {
            return;
        }
        self.detach(n);
        self.parked.remove(&n);
        self.nodes[n as usize].parent = p;
        if b == 0 {
            let last = self.nodes[p as usize].last;
            self.nodes[n as usize].prev = last;
            self.nodes[n as usize].next = 0;
            if last != 0 {
                self.nodes[last as usize].next = n;
            } else {
                self.nodes[p as usize].first = n;
            }
            self.nodes[p as usize].last = n;
        } else {
            let bprev = self.nodes[b as usize].prev;
            self.nodes[n as usize].next = b;
            self.nodes[n as usize].prev = bprev;
            if bprev != 0 {
                self.nodes[bprev as usize].next = n;
            } else {
                self.nodes[p as usize].first = n;
            }
            self.nodes[b as usize].prev = n;
        }
    }

    pub(super) fn detach(&mut self, n: u32) {
        let (p, prev, next) = {
            let node = &self.nodes[n as usize];
            (node.parent, node.prev, node.next)
        };
        if p == 0 {
            return;
        }
        // An exiting element painted before this one is now painted before the one after it.
        for layer in &mut self.retiring {
            if layer.next == n { layer.next = next; }
        }
        if prev != 0 {
            self.nodes[prev as usize].next = next;
        } else {
            self.nodes[p as usize].first = next;
        }
        if next != 0 {
            self.nodes[next as usize].prev = prev;
        } else {
            self.nodes[p as usize].last = prev;
        }
        let node = &mut self.nodes[n as usize];
        node.parent = 0;
        node.prev = 0;
        node.next = 0;
    }

    pub(super) fn unmap(&mut self, n: u32) {
        self.invalidate_scroll(n);
        let slot = self.nodes[n as usize].id & 0xffffff;
        if slot != 0 && slot < self.max_slots && self.slot_map[slot as usize] == n {
            self.slot_map[slot as usize] = 0;
            self.cleared.push(slot);
        }
        if self.root == n {
            self.root = 0;
        }
        let mut c = self.nodes[n as usize].first;
        while c != 0 {
            self.unmap(c);
            c = self.nodes[c as usize].next;
        }
    }

    pub(super) fn destroy(&mut self, n: u32) {
        self.unmap(n);
        self.detach(n);
        self.retire_tree(n);
    }

    pub(super) fn retire_tree(&mut self, n: u32) {
        // When a node is really deleted, its bindings are removed automatically.
        if !self.values.binds.is_empty() {
            self.values.unbind_node(n);
        }
        if !self.gestures.idle() {
            self.gestures.remove_node(&mut self.values, n);
            self.flush_gestures();
        }
        let mut c = self.nodes[n as usize].first;
        while c != 0 {
            let next = self.nodes[c as usize].next;
            self.nodes[c as usize].parent = 0;
            self.retire_tree(c);
            c = next;
        }
        self.edit.remove(n);
        self.inline.remove(n);
        self.parked.remove(&n);
        self.fixed.retain(|&f| f != n);
        for layer in &mut self.retiring {
            if layer.parent == n { layer.parent = 0; }
        }
        self.nodes[n as usize].flags = 0;
        self.retired.push(n);
    }

    /// Retired nodes are neither reachable nor reusable. The old generation
    /// owns image references, path data and gradients until the backend fence.
    pub(super) fn reclaim_retired(&mut self) {
        for n in self.retired.drain(..) {
            let mut node = std::mem::take(&mut self.nodes[n as usize]);
            if let Some(mut block) = node.anim.take() {
                block.chans.clear();
                self.anim_pool.push(block);
            }
            if let Some(image) = node.image {
                self.images.unref(image.image);
            }
            self.node_high.remove(&n);
            self.free_nodes.push(n);
        }
    }

    pub(super) fn remove(&mut self, r: &RemoveRec) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let m = plain_motion(r.motion);
        let d = self.cur_delay;
        {
            let node = &self.nodes[n as usize];
            if m.kind == MotionKind::None || node.parent == 0 || (node.flags & HAS_BOX) == 0 {
                self.destroy(n);
                return;
            }
        }
        let parent = self.nodes[n as usize].parent;
        let [x, y, _, _, sx, sy] = self.screen_box(parent, 0);
        let p = &self.nodes[parent as usize];
        let origin = [x - sx * p.value(Prop::ScrollX) as f32, y - sy * p.value(Prop::ScrollY) as f32];
        let mut opacity = 1.;
        let mut a = parent;
        while a != 0 {
            let ancestor = &self.nodes[a as usize];
            opacity *= ancestor.mul_loop(Prop::Opacity, self.now).clamp(0., 1.);
            a = ancestor.parent;
        }
        let next = self.nodes[n as usize].next;
        // What holds a fixed node was not clipped by its parent: it is painted over everything, as a root is.
        let parent = if self.holds_fixed(n) { 0 } else { parent };
        self.retiring.push(RetiringLayer { node: n, parent, next, origin, scale: [sx, sy], opacity });
        self.unmap(n);
        self.detach(n);
        let pool = &mut self.anim_pool;
        let node = &mut self.nodes[n as usize];
        node.flags |= EXITING;
        node.start_d(pool, Prop::Opacity, r.opacity as f64, &m, d);
        if r.dx != 0.0 {
            let t = node.chan(Prop::X).target + r.dx as f64;
            node.start_d(pool, Prop::X, t, &m, d);
        }
        if r.dy != 0.0 {
            let t = node.chan(Prop::Y).target + r.dy as f64;
            node.start_d(pool, Prop::Y, t, &m, d);
        }
        if r.scale != 1.0 {
            node.start_d(pool, Prop::ScaleX, r.scale as f64, &m, d);
            node.start_d(pool, Prop::ScaleY, r.scale as f64, &m, d);
        }
        if !node.exit_running() {
            self.finish_exit(n);
        } else {
            self.mark(n);
        }
    }

    pub(super) fn finish_exit(&mut self, n: u32) {
        self.retiring.retain(|layer| layer.node != n);
        self.side.emit_wide(CompositorEventKind::Removed, self.nodes[n as usize].id,
            self.node_high.get(&n).copied().unwrap_or(0), self.frame_no, self.applied_seq as u32, 0., 0.);
        self.detach(n);
        self.retire_tree(n);
    }

    pub(super) fn set_box(&mut self, r: &BoxRec) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let d = self.cur_delay;
        let pool = &mut self.anim_pool;
        let node = &mut self.nodes[n as usize];
        let m = plain_motion(r.motion);
        let x = r.x;
        let y = r.y;
        let w = r.w;
        let h = r.h;
        let flags = r.flags;
        let had = (node.flags & HAS_BOX) != 0;
        let animated = had && m.kind != MotionKind::None;
        if animated {
            if (flags & BoxFlag::NoMove) == 0 {
                if x != node.x {
                    let mut c = node.chan(Prop::X);
                    shift(&mut c, node.x - x, &m, d);
                    node.put(pool, Prop::X, c);
                }
                if y != node.y {
                    let mut c = node.chan(Prop::Y);
                    shift(&mut c, node.y - y, &m, d);
                    node.put(pool, Prop::Y, c);
                }
            }
            if (flags & BoxFlag::InstantSize) != 0 {
                node.rest(pool, Prop::ClipW, w.into());
                node.rest(pool, Prop::ClipH, h.into());
            } else if w != node.w || h != node.h {
                if (flags & BoxFlag::SizeScale) != 0 {
                    if w > 0.0 && node.w > 0.0 {
                        let mut c = node.chan(Prop::ScaleX);
                        c.value = (c.value as f32 * node.w / w).into();
                        c.start_after(1.0, &m, d, 0.0);
                        node.put(pool, Prop::ScaleX, c);
                    }
                    if h > 0.0 && node.h > 0.0 {
                        let mut c = node.chan(Prop::ScaleY);
                        c.value = (c.value as f32 * node.h / h).into();
                        c.start_after(1.0, &m, d, 0.0);
                        node.put(pool, Prop::ScaleY, c);
                    }
                } else {
                    let (nw, nh) = (node.w, node.h);
                    let mut cw = node.chan(Prop::ClipW);
                    if !cw.active() {
                        cw.rest(nw.into());
                    }
                    let mut ch = node.chan(Prop::ClipH);
                    if !ch.active() {
                        ch.rest(nh.into());
                    }
                    cw.start_after(w.into(), &m, d, 0.0);
                    ch.start_after(h.into(), &m, d, 0.0);
                    node.put(pool, Prop::ClipW, cw);
                    node.put(pool, Prop::ClipH, ch);
                }
            }
            if (flags & BoxFlag::KeepOpacity) == 0 {
                if (flags & BoxFlag::InstantOpacity) != 0 {
                    node.rest(pool, Prop::Opacity, r.opacity as f64);
                } else {
                    node.start_d(pool, Prop::Opacity, r.opacity as f64, &m, d);
                }
            }
        } else {
            node.rest(pool, Prop::ClipW, w.into());
            node.rest(pool, Prop::ClipH, h.into());
            if (flags & BoxFlag::KeepOpacity) == 0 {
                node.rest(pool, Prop::Opacity, r.opacity as f64);
            }
        }
        node.x = r.x;
        node.y = r.y;
        node.w = r.w;
        node.h = r.h;
        if self.gestures.has_binds() { self.gestures.drawer_size(n, [node.fw(), node.fh()]); }
        node.flags = (node.flags | HAS_BOX) & !(CLIP | FIXED | DOCK | AVOID_SCROLL | HIT_THROUGH | INERT | WHEEL);
        if flags & BoxFlag::HitThrough != 0 { node.flags |= HIT_THROUGH; }
        if flags & BoxFlag::Wheel != 0 { node.flags |= WHEEL; }
        if flags & BoxFlag::Inert != 0 { node.flags |= INERT; }
        if flags & BoxFlag::KeyboardDock != 0 { node.flags |= DOCK; }
        if flags & BoxFlag::KeyboardScroll != 0 { node.flags |= AVOID_SCROLL; }
        if (flags & BoxFlag::Clip) != 0 {
            node.flags |= CLIP;
        }
        if (flags & BoxFlag::Fixed) != 0 {
            node.flags |= FIXED;
            if !self.fixed.contains(&n) { self.fixed.push(n); }
        } else if !self.fixed.is_empty() {
            self.fixed.retain(|&f| f != n);
        }
        if (node.flags & SCROLL) != 0 {
            node.clamp_scroll(pool);
        }
        self.mark(n);
    }

    /// Put node n on advance's list if it belongs there (AnimBlock / PaintBlock, momentum, scroll, exit).
    #[inline]
    pub(super) fn mark(&mut self, n: u32) {
        let node = &mut self.nodes[n as usize];
        if (node.flags & BUSY) == 0 && node.needs_busy() {
            node.flags |= BUSY;
            self.busy.push(n);
        }
    }

    pub(super) fn set_paint(&mut self, r: &PaintRec) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let d = self.cur_delay;
        let node = &mut self.nodes[n as usize];
        let first = (node.flags & HAS_PAINT) == 0;
        node.flags |= HAS_PAINT;
        let m = plain_motion(r.motion);
        let moving = !first && m.kind != MotionKind::None;
        let mc = if moving && (r.anim & PaintAnim::Colors) != 0 { Some(&m) } else { None };
        let ms = if moving && (r.anim & PaintAnim::Shadow) != 0 { Some(&m) } else { None };
        node.set_color(G_BG, r.background, mc, d);
        node.set_color(G_BORDER, r.borderColor, mc, d);
        node.border_width = r.borderWidth;
        let sides = [r.borderTop, r.borderRight, r.borderBottom, r.borderLeft];
        if sides != [0.0; 4] {
            node.deco_mut().border_sides = sides;
        } else if let Some(d) = node.deco.as_mut() {
            d.border_sides = [0.0; 4];
        }
        node.radius = r.radius;
        let radii = [r.radiusTopLeft, r.radiusTopRight, r.radiusBottomRight, r.radiusBottomLeft];
        if radii != [0.0; 4] {
            node.deco_mut().radii = radii;
        } else if let Some(d) = node.deco.as_mut() {
            d.radii = [0.0; 4];
        }
        node.set_color(G_SHADOW, r.shadowColor, ms, d);
        node.set_scalar(P_SHX, r.shadowX, ms, d);
        node.set_scalar(P_SHY, r.shadowY, ms, d);
        node.set_scalar(P_BLUR, r.shadowBlur, ms, d);
        node.set_scalar(P_SPREAD, r.shadowSpread, ms, d);
        node.set_color(G_RING, r.ringColor, ms, d);
        node.set_color(G_RING_OFFSET, r.ringOffsetColor, ms, d);
        node.set_scalar(P_RINGW, r.ringWidth, ms, d);
        node.set_scalar(P_RINGOFF, r.ringOffset, ms, d);
        self.mark(n);
    }

    /// Test interface (lapis_paint_state): k 0..5 colors used for drawing; 100 + j / 200 + j value / velocity of paint channel j (NaN without PaintBlock).
    pub fn debug_paint(&self, id: u32, k: u32) -> f64 {
        let n = self.lookup(id);
        if n == 0 {
            return f64::NAN;
        }
        let node = &self.nodes[n as usize];
        if k < COLOR_GROUPS {
            return node.color_field(k) as f64;
        }
        let j = k % 100;
        let Some(pb) = node.paint.as_ref() else { return f64::NAN };
        if j >= PAINT_CHANS {
            return f64::NAN;
        }
        if k >= 200 {
            pb.chans[j as usize].velocity
        } else {
            pb.chans[j as usize].value
        }
    }

    pub(super) fn set_loop(&mut self, r: &LoopRec, keys: &[LoopKey]) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let now = self.now;
        let node = &mut self.nodes[n as usize];
        if r.count == 0 {
            let Some(loops) = node.loops.as_mut() else { return };
            if r.prop >= Prop::Count {
                for t in loops.iter_mut() {
                    *t = None;
                }
                return;
            }
            loops[r.prop as usize] = None;
            return;
        }
        let p = r.prop;
        if p >= Prop::Count || p == Prop::ClipW || p == Prop::ClipH || p == Prop::ScrollX || p == Prop::ScrollY || r.period <= 0.0 || r.period.is_nan() {
            return;
        }
        let loops = node.loops.get_or_insert_with(Box::default);
        loops[p as usize] = Some(Track { start: now, period: r.period as f64, flags: r.flags, keys: keys.to_vec(), iterations: 0.0, delay: 0.0, direction: 0, fill: 0, pending: false });
    }

    /// Keyframes: like Loop plus iteration count, direction, fill and delay; a finite track sends AnimationEnd when it ends (checked in advance).
    pub(super) fn set_keyframes(&mut self, r: &KeyframesRec, keys: &[LoopKey]) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        if r.count == 0 {
            let l = LoopRec { id: r.id, prop: r.prop, flags: 0, period: 0.0, count: 0 };
            self.set_loop(&l, keys);
            return;
        }
        let p = r.prop;
        let it = r.iterations as f64;
        if p >= Prop::Count || p == Prop::ClipW || p == Prop::ClipH || p == Prop::ScrollX || p == Prop::ScrollY || r.period <= 0.0 || r.period.is_nan() || it < 0.0 || !it.is_finite() {
            return;
        }
        let now = self.now;
        let delay = fmax(0.0, r.delay as f64) + self.cur_delay;
        let node = &mut self.nodes[n as usize];
        let loops = node.loops.get_or_insert_with(Box::default);
        loops[p as usize] = Some(Track {
            start: now,
            period: r.period as f64,
            flags: r.flags,
            keys: keys.to_vec(),
            iterations: it,
            delay: if delay.is_finite() { delay } else { 0.0 },
            direction: if r.direction <= KeyDirection::AlternateReverse { r.direction } else { 0 },
            fill: r.fill & KeyFill::Both,
            pending: it > 0.0,
        });
        if it > 0.0 {
            node.flags |= KEYS;
            self.mark(n);
        }
    }

    /// A finite keyframe track has ended: send AnimationEnd (not while exiting) and drop tracks without Forwards.
    pub(super) fn check_keys(&mut self, i: usize, exiting: bool) {
        let now = self.now;
        let id = self.nodes[i].id;
        let mut ended = [false; PROPS];
        let mut left = false;
        {
            let node = &mut self.nodes[i];
            let Some(loops) = node.loops.as_mut() else {
                node.flags &= !KEYS;
                return;
            };
            for (p, slot) in loops.iter_mut().enumerate() {
                let Some(t) = slot.as_mut() else { continue };
                if !t.pending {
                    continue;
                }
                if !t.ended(now) {
                    left = true;
                    continue;
                }
                t.pending = false;
                ended[p] = true;
                if (t.fill & KeyFill::Forwards) == 0 {
                    *slot = None;
                }
            }
            if !left {
                node.flags &= !KEYS;
            }
        }
        if !exiting {
            for (p, e) in ended.iter().enumerate() {
                if *e {
                    self.emit(CompositorEventKind::AnimationEnd, id, p as f64, 0.0);
                }
            }
        }
    }

    /// AnimateColor: move one color from its current value (HasFrom: jump to from first) and velocity to target after delay; send AnimationEnd when all four components stop.
    pub(super) fn animate_color(&mut self, r: &AnimColorRec) {
        let n = self.lookup(r.id);
        if n == 0 || r.slot >= COLOR_GROUPS {
            return;
        }
        let g = r.slot;
        let m = plain_motion(r.motion);
        let delay = fmax(0.0, r.delay as f64) + self.cur_delay;
        let node = &mut self.nodes[n as usize];
        if (r.flags & AnimFlag::HasFrom) != 0 {
            node.set_color(g, r.from, None, 0.0);
        }
        node.ensure_paint();
        let pb = node.paint.as_mut().unwrap();
        pb.targets[g as usize] = r.target;
        pb.notify |= 1 << g;
        let lab = color::to_lab(r.target);
        for k in 0..4 {
            pb.chans[(g * 4 + k) as usize].start_after(lab[k as usize], &m, delay, 0.0);
        }
        self.mark(n);
    }

    #[cfg(lapis_text)]
    pub(super) fn set_text_run(&mut self, r: &TextRunRec, glyphs: &[TextGlyph]) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let d = self.cur_delay;
        let node = &mut self.nodes[n as usize];
        let first = (node.flags & HAS_GLYPHS) == 0;
        node.flags |= HAS_GLYPHS;
        let m = plain_motion(r.motion);
        node.set_color(G_TEXT, r.color, if !first && m.kind != MotionKind::None { Some(&m) } else { None }, d);
        // font of a platform glyph run carries only decoration bits (the face itself expresses italic).
        let text = node.text.get_or_insert_with(|| Box::new(TextBlock {
            glyphs: Vec::new(), runs: Vec::new(), font: r.flags, font_size: r.size,
        }));
        text.glyphs.clear();
        text.font = r.flags;
        text.font_size = r.size;
        if text.runs.len() != glyphs.len() || !text.runs.iter().zip(glyphs).all(|(a, b)|
            a.face == b.face && a.glyph == b.glyph && a.x.to_bits() == b.x.to_bits() && a.y.to_bits() == b.y.to_bits())
        {
            text.runs.clear();
            text.runs.extend_from_slice(glyphs);
        }
        self.mark(n);
    }

    pub(super) fn set_glyphs(&mut self, r: &GlyphsRec, glyphs: &[Glyph]) {
        let n = self.lookup(r.id);
        if n == 0 {
            return;
        }
        let d = self.cur_delay;
        let node = &mut self.nodes[n as usize];
        let first = (node.flags & HAS_GLYPHS) == 0;
        node.flags |= HAS_GLYPHS;
        let m = plain_motion(r.motion);
        node.set_color(G_TEXT, r.color, if !first && m.kind != MotionKind::None { Some(&m) } else { None }, d);
        // SetGlyphs preserves any platform runs.
        let text = node.text.get_or_insert_with(|| Box::new(TextBlock {
            glyphs: Vec::new(),
            #[cfg(lapis_text)]
            runs: Vec::new(),
            font: r.font,
            font_size: r.size,
        }));
        text.font = r.font;
        text.font_size = r.size;
        if text.glyphs.len() != glyphs.len() || !text.glyphs.iter().zip(glyphs).all(|(a, b)|
            a.glyph == b.glyph && a.x.to_bits() == b.x.to_bits() && a.y.to_bits() == b.y.to_bits())
        {
            text.glyphs.clear();
            text.glyphs.extend_from_slice(glyphs);
        }
        self.mark(n);
    }

    pub(super) fn animate(&mut self, r: &AnimateRec) {
        let n = self.lookup(r.id);
        if n == 0 || r.prop >= Prop::Count || r.prop == Prop::ClipW || r.prop == Prop::ClipH {
            return;
        }
        let delay = fmax(0.0, r.delay as f64) + self.cur_delay;
        let pool = &mut self.anim_pool;
        let node = &mut self.nodes[n as usize];
        let mut c = node.chan(r.prop);
        if (r.flags & AnimFlag::HasFrom) != 0 {
            c.rest(r.from as f64);
        }
        let mut m = r.motion;
        let v0 = if (r.flags & AnimFlag::HasVelocity) != 0 { r.velocity as f64 } else { 0.0 };
        if (r.flags & AnimFlag::HasVelocity) != 0 && (delay <= 0.0 || delay.is_nan()) {
            c.velocity = v0;
        }
        let mut target = r.target as f64;
        if r.prop == Prop::ScrollX || r.prop == Prop::ScrollY {
            if let Some(s) = node.scroll.as_mut() {
                s.axes[(r.prop - Prop::ScrollX) as usize] = Default::default();
            }
            if (node.flags & SCROLL) != 0 {
                target = if r.prop == Prop::ScrollX { node.clamp_x(target) } else { node.clamp_y(target) };
                // Decay on a scroll container: clamp into the scroll range (intersected with the given [min, max]).
                if m.kind == MotionKind::Decay {
                    let (lo, hi) = if r.prop == Prop::ScrollX { (node.clamp_x(f64::NEG_INFINITY), node.clamp_x(f64::INFINITY)) } else { (node.clamp_y(f64::NEG_INFINITY), node.clamp_y(f64::INFINITY)) };
                    let (a, b) = if m.p1 < m.p2 { (fmax(lo, m.p1 as f64), fmin(hi, m.p2 as f64)) } else { (lo, hi) };
                    if a < b {
                        m.p1 = a as f32;
                        m.p2 = b as f32;
                    } else {
                        // The range is a single point (locked axis, content not larger than the container): nothing to scroll, stop there at once.
                        m = Motion { kind: MotionKind::None, ..m };
                        target = a;
                    }
                }
            }
        }
        if delay > 0.0 {
            c.start_after(target, &m, delay, v0);
        } else {
            c.start(target, &m);
        }
        node.put(pool, r.prop, c);
        self.mark(n);
    }
}
