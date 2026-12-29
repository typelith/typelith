//! Execute decoded commands after the last UiCommit chunk, against the
//! same generational handles as the tree mutations in that transaction.
use super::*;
use lapis_edit::rich::TransferItem;
use crate::segments::protocol::{EditCommand, EditEvents, EditKind, OpenKind};

impl LapisCompositor {
    pub(crate) fn validate_edits(&self, commands: &[(EditKind, EditCommand, String, Vec<u16>)]) -> lith::Result<()> {
        use EditKind::*;
        if commands.is_empty() {
            return Ok(());
        }
        let mut fields: HashMap<i64, i64> = self.edit.fields.iter().map(|(&n, f)| (n, f.text)).collect();
        for (kind, row, _, units) in commands {
            let id = row.target as i64;
            match kind {
                Attach => {
                    fields.insert(id, row.anchor as i64);
                }
                Detach => {
                    fields.remove(&id);
                }
                Display => {
                    let leaf = *fields.get(&id).ok_or("lapis: missing field")?;
                    if !self.ui.valid(leaf) {
                        return Err("lapis: detached field text".into());
                    }
                    let i = self.ui.index(id);
                    if i == 0 || !matches!(self.ui.kind_of(i), crate::ui::tree::K_INPUT | crate::ui::tree::K_TEXTAREA) {
                        return Err("lapis: field text requires an input or textarea".into());
                    }
                }
                Ime if row.flags != 0 && (row.base_revision as u64) == 4 => {
                    let sel = String::from_utf16_lossy(units);
                    Command::from_selector(&sel).ok_or("lapis: unknown edit command")?;
                }
                FilterRules | Filter | KeyboardTraits | Attribute => {
                    return Err("lapis: unexpected edit command".into());
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub(crate) fn apply_edits(&mut self, commands: Vec<(EditKind, EditCommand, String, Vec<u16>)>) -> lith::Result<bool> {
        let mut reply = EditEvents::default();
        let ran = self.run_edits(commands, &mut reply);
        // What ran before a command that failed has happened: its replies go out all the same.
        if !reply.results.is_empty() || !reply.strings.is_empty() {
            self.events.as_mut().ok_or("lapis: missing event slot")?.publish_edits(reply)?;
            return ran.map(|()| true);
        }
        ran.map(|()| false)
    }

    fn run_edits(&mut self, commands: Vec<(EditKind, EditCommand, String, Vec<u16>)>, reply: &mut EditEvents) -> lith::Result<()> {
        use EditKind::*;
        let mut items = vec![];
        for (kind, row, key, units) in commands {
            let EditCommand { target: id, base_revision: rev, anchor: a, head: h, start, end, flags, .. } = row;
            let value = || String::from_utf16_lossy(&units);
            let on = flags != 0;
            let (sid, base_rev) = (id as u64, rev as u64);
            let out = &mut reply.results;
            match kind {
                Attach => self.edit.attach(id as i64, a as i64, on),
                Detach => self.edit_detach(id),
                Open => out.push(match OpenKind::from_u32(flags) {
                    Some(OpenKind::Field) => self.edit_open(id),
                    document => self.surface_open(id, document == Some(OpenKind::ReadOnlyDocument)),
                }),
                Close => if on { self.edit.close(id as i64) } else { self.surface_close(id) },
                Focus => self.focus_surface(id, on),
                Transfer => {
                    let items: Vec<TransferItem> = std::mem::take(&mut items);
                    self.surface_write(move |main| {
                        if let Some((s, c)) = main.editable(sid) {
                            if !c.config().read_only { s.transfer(on, items); }
                        } else if let Some(plain) = items.iter().find(|i| i.mime == "text/plain") {
                            main.platform.with(sid, |core| {
                                let origin = if on { Origin::Drop } else { Origin::Paste };
                                core.replace(core.selection().range(), &utf16(&plain.data), origin);
                            });
                        }
                    });
                }
                PairRules | KeyBindings | IntentMode | PairsEnabled | History => {
                    let mut main = self.edit.main.lock();
                    let Some((s, _)) = main.editable(sid) else { continue };
                    match kind {
                        PairRules => { s.rules.pairs.insert(utf16(&key), units); }
                        KeyBindings => { s.rules.keys.insert((key, a as u32), on); }
                        IntentMode => s.rules.ssot = on,
                        PairsEnabled => s.rules.suppress_pairs = !on,
                        History => (s.can_undo, s.can_redo) = (on, a != 0.),
                        _ => unreachable!(),
                    }
                }
                Atomic => self.surface_atomic(id, on),
                Commit if on => self.edit.send(Msg::Rewrite(Rewrite { sid, base_rev, range: start as u32..end as u32, text: units, sel: None, force: flags == 2 })),
                Commit => out.push(self.surface_commit(id, a, rev) as u8 as f64),
                Select if flags == 2 => *out = self.edit_select(id, a, h),
                Select if on => self.edit.send(Msg::SetSel(SetSel { sid, base_rev, sel: Selection::new(a as u32, h as u32), origin: Origin::from_code(start as u32) })),
                Select => out.push(self.surface_select(id, rev, a, start, h, end) as u8 as f64),
                Acknowledge => self.edit.send(Msg::Ack { sid, rev: base_rev }),
                Value => out.push(self.edit_set_value(id, &units) as u8 as f64),
                Snapshot => if let Some(c) = self.edit.snapshot(id as i64) {
                    let (ms, me) = c.marked.as_ref().map_or((-1., -1.), |(m, _)| (m.start as f64, m.end as f64));
                    out.extend([c.rev as f64, c.selection.anchor as f64, c.selection.focus as f64, ms, me]);
                    reply.push_units(&c.text);
                },
                Display => {
                    let leaf = self.edit.fields.get(&(id as i64)).ok_or("lapis: missing field")?.text;
                    if !self.ui.valid(leaf) { return Err("lapis: detached field text".into()); }
                    let text: Arc<[u16]> = if on {
                        vec![0x2022; seg::grapheme_boundaries(&units).len().saturating_sub(1)].into()
                    } else { units.into() };
                    self.ui.set_field_text(id as i64, text.clone())?;
                    self.ui.set_text(leaf, text);
                }
                Key => out.push(if on { self.edit_key(id, &key, a) } else { self.surface_key(id, &key, &value(), a) } as u8 as f64),
                Ime if !on => self.surface_ime(id, rev, &value(), a, h, start, end),
                Ime if base_rev == 4 => {
                    let cmd = Command::from_selector(&value()).ok_or("lapis: unknown edit command")?;
                    editor_command(&self.edit.main, &mut self.edit.memory, sid, &cmd);
                }
                Ime => self.edit.with_session(sid, |c| match base_rev {
                    0 => c.set_marked(&units, a as u32..h as u32, opt_range(start, end)),
                    1 => c.insert(&units, opt_range(start, end), Origin::Ime),
                    2 => c.unmark(),
                    3 => c.discard_marked(),
                    _ => {}
                }),
                Item => items.push(TransferItem { mime: key, data: value() }),
                Clipboard if on => self.edit.main.lock().surface.static_copy = units,
                Clipboard => out.push(self.clipboard_write_text(&value()) as u8 as f64),
                Tick => self.edit_tick(id),
                Platform => out.push(self.edit_platform() as u8 as f64),
                Listeners => self.edit.main.lock().surface.ts_keydown = on,
                // A barrier; 0 and 1 are the answers to a key
                Reply if flags == 2 => { let _scope = self.enter_host(); lapis_host::text_edit::answer(id as u64); }
                Reply => self.edit_key_reply(id, on),
                Accessibility => out.push(self.edit_a11y_replace(sid, &value(), on) as u8 as f64),
                Resigned | Changed => {
                    let mut main = self.edit.main.lock();
                    let ids = if kind == Resigned { &mut main.ios.resigned } else { &mut main.ios.changed };
                    *out = self.edit.nodes_of(&ids.drain(..).collect::<Vec<_>>());
                }
                Counters => *out = self.surface_counters(),
                Busy => out.push((self.edit.main.lock().platform.busy() || !self.edit.ready.is_empty()) as u8 as f64),
                Latency => if !self.edit.registered { self.edit.main.lock().platform.set_latency(a as u64, h as u64); },
                Geometry => *out = self.query_geometry(row)?,
                Pointer => out.push(self.surface_pointer(row) as u8 as f64),
                Appearance => if id == 0. { self.edit.appearance.clear(); } else { self.edit.appearance.push(row); },
                _ => return Err("lapis: unexpected edit command".into()),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::style::{StyleProps, B_BORDERW, B_PADL, B_PADR, T_TEXTALIGN};
    use crate::ui::tree::tests::capability_table;
    use crate::ui::tree::EmbeddedFont;
    use lapis_edit::utf16;

    /// The answer to a barrier (flags 2) is only the newest token: nothing takes a record of it, on iOS not one of a key either.
    #[test]
    fn the_answer_to_a_barrier_is_not_kept_as_that_of_a_key() {
        let mut app = LapisCompositor::new();
        let mut answer = |token: u32, flags| {
            let row = EditCommand { target: token.into(), flags, ..Default::default() };
            app.apply_edits(vec![(EditKind::Reply, row, String::new(), vec![])]).unwrap();
            app.edit.main.lock().surface.replies.iter().copied().collect::<Vec<_>>()
        };
        for token in 1..=1000 { assert_eq!(answer(token, 2), []); }
        assert_eq!(answer(1001, 0), [(1001, false)]);
        assert_eq!(answer(1002, 1), [(1001, false), (1002, true)]);
    }

    #[test]
    fn typing_two_hundred_characters_scrolls_the_painted_box_in_one_layout() {
        let mut app = LapisCompositor::new();
        app.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let input = app.ui.create_element(7);
        let wrapper = app.ui.create_element(1);
        let text = app.ui.create_text(vec![]);
        app.ui.insert(input, wrapper, 0);
        app.ui.insert(wrapper, text, 0);
        app.ui.set_style_value(wrapper, 0, 2, 100.);
        app.ui.set_style_value(wrapper, 44, 1, 2.);
        app.edit.attach(input, text, false);
        let sid = app.edit_open(input as f64);
        app.edit.appearance.push(EditCommand {
            target: input as f64, flags: 1, end: 2., ..Default::default()
        });
        for n in 1..=200 {
            app.edit.with_session(sid as u64, |c| c.insert(&utf16("k"), None, Origin::Ime));
            let value = app.edit.snapshot(input).unwrap().text.clone();
            assert_eq!(value.len(), n);
            app.ui.set_text(text, value.to_vec());
            app.layout(input as f64, 100., 30.);
            assert_eq!(app.ui.layout_passes, n);
            let [left, _, width, _] = app.ui.node_box(wrapper);
            let layer = app.edit.layers.last().unwrap().1;
            let x = left + layer.caretX as f64;
            assert!(x >= 0. && x + layer.caretW as f64 <= width + 0.01, "key {n}: {x}/{width}");
            app.ui.clear_dirty();
        }
        assert!(app.ui.node_box(wrapper)[0] < -500.);
        app.edit.close(input);
        app.layout(input as f64, 100., 30.);
        assert_eq!(app.ui.node_box(wrapper)[0], 0.);
    }

    fn edit_field(multiline: bool, caret: f64, [left, right, border, align]: [f64; 4]) -> (LapisCompositor, i64, i64, i64) {
        let mut app = LapisCompositor::new();
        app.ui.set_measure(Some(Box::new(EmbeddedFont)));
        let field = app.ui.create_element(if multiline { 8 } else { 7 });
        let wrapper = app.ui.create_element(1);
        let text = app.ui.create_text(vec![]);
        app.ui.insert(field, wrapper, 0);
        app.ui.insert(wrapper, text, 0);
        app.ui.set_style_value(wrapper, 0, 2, 100.);
        let style = StyleProps {
            mask: B_PADL | B_PADR | B_BORDERW, pad_l: left as _, pad_r: right as _, border_w: border as _,
            mask4: T_TEXTALIGN, text_align: align as _, ..StyleProps::default()
        };
        app.ui.register_styles(&capability_table(&[(0, 0, style)])).unwrap();
        app.ui.set_style(field, 1);
        app.edit.attach(field, text, multiline);
        app.edit.appearance.push(EditCommand { target: field as f64, flags: 1, end: caret, ..Default::default() });
        (app, field, wrapper, text)
    }

    /// `caret-color: transparent` is a colour, not the absence of one: no caret is painted.
    #[test]
    fn a_transparent_caret_colour_paints_no_caret() {
        use crate::wire::EditLayerFlag;
        for (colour, painted) in [(None, true), (Some(0xff0000ff), true), (Some(0), false)] {
            let (mut app, field, ..) = edit_field(false, 2., [0.; 4]);
            let mut style = StyleProps::default();
            if let Some(c) = colour { style.mask3 = crate::ui::style::M_CARETCOLOR; style.caret_color = c; }
            app.ui.register_styles(&capability_table(&[(0, 0, style)])).unwrap();
            app.ui.set_style(field, 1);
            app.edit.appearance[0].anchor = 255.;
            app.edit_open(field as f64);
            app.layout(field as f64, 100., 30.);
            // A field with neither caret nor marked text has no layer at all.
            let shows = app.edit.layers.last().is_some_and(|l| l.1.flags & EditLayerFlag::Caret != 0);
            assert_eq!(shows, painted, "{colour:?}");
        }
    }

    fn right_aligned_input(left: f64, right: f64) -> (LapisCompositor, i64, i64, i64) {
        let (mut app, field, wrapper, text) = edit_field(false, 2., [left, right, 4., 2.]);
        app.ui.set_style_value(field, 34, 1, 2.);
        app.ui.set_style_value(wrapper, 44, 1, 2.);
        app.edit.appearance[0].anchor = 255.;
        (app, field, wrapper, text)
    }

    #[test]
    fn right_aligned_text_only_moves_by_the_caret_width_missing_from_the_padding() {
        for (left, padding, shift) in [(0., 12., 0.), (0., 0., 2.), (12., 0.5, 1.5)] {
            let (mut app, field, wrapper, text) = right_aligned_input(left, padding);
            let right = |app: &mut LapisCompositor| {
                app.layout(field as f64, 100., 30.);
                let g = app.ui.text_geometry(text).unwrap().0;
                let line = &g.paragraphs[0].lines[0];
                app.ui.node_box(wrapper)[0] as f32 + g.content.x + line.x + line.width
            };
            app.ui.set_text(text, utf16("hint"));
            let resting = right(&mut app);
            assert!((resting - (96. - padding as f32)).abs() < 0.01);
            let sid = app.edit_open(field as f64) as u64;
            assert_eq!(right(&mut app), resting);
            app.edit.with_session(sid, |c| c.insert(&utf16("k"), None, Origin::Ime));
            app.ui.set_text(text, utf16("k"));
            let typed = right(&mut app);
            assert!((typed - (resting - shift)).abs() < 0.01);
            let layer = app.edit.layers.last().unwrap().1;
            assert_eq!(layer.caretW, 2.);
            let x = app.ui.node_box(wrapper)[0] as f32 + layer.caretX;
            assert!((x - typed).abs() < 0.01 && x >= 4. && x + layer.caretW <= 96.01);
            app.edit.close(field);
            assert!((right(&mut app) - resting).abs() < 0.01);
            app.edit_open(field as f64);
            assert_eq!(right(&mut app), typed);
        }
    }

    #[test]
    fn long_input_scrolls_back_to_the_same_end_with_the_caret_in_the_padding() {
        use crate::transport::{Config, Transport};
        let (mut app, field, wrapper, text) = right_aligned_input(12., 12.);
        let value = utf16("MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM");
        let end = value.len() as u32;
        assert!(app.edit_set_value(field as f64, &value));
        app.ui.set_text(text, value);
        let sid = app.edit_open(field as f64) as u64;
        let mut producer = crate::ui::producer::Producer::new(field);
        let mut t = Transport::new(Config { width: 100, height: 30, clear_color: 0xffffffff, max_slots: 16, ..Default::default() }).unwrap();
        let mut comp = crate::compositor::Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(100, 30)));
        let mut at = |pos| {
            app.edit.with_session(sid, |c| c.set_selection(pos, pos, Affinity::Downstream, Origin::Program));
            app.layout(field as f64, 100., 30.);
            let left = app.ui.node_box(wrapper)[0] as f32;
            let layer = app.edit.layers.last().unwrap().1;
            let x = left + layer.caretX;
            assert!((x - if pos == 0 { 16. } else { 84. }).abs() < 0.01);
            let main = app.edit.main.lock();
            let caret = main.caret_rect().unwrap();
            assert!((caret.x - x).abs() < 0.01);
            assert_eq!(main.character_index_for_point(x, caret.y + 1.), u64::from(pos));
            drop(main);

            let mut tx = producer.generate(&mut app.ui).tx;
            for (id, rec, rects) in app.edit.layers.drain(..) {
                tx.edit_layer(id, rec, &rects).unwrap();
            }
            t.commit(&mut tx).unwrap();
            comp.frame(0.);
            let pixels = comp.backend.read_back();
            let blank = |col: usize| pixels.as_chunks::<100>().0.iter().skip(4).take(22).all(|row| row[col] == 0xffffffff);
            assert!(pos == 0 || !blank(84) && !blank(85), "the caret is drawn in the padding");
            assert!(!(18..84).all(blank));
            left
        };
        let scrolled = at(end);
        assert!(scrolled < 0.);
        assert_eq!(at(0), 16.);
        assert_eq!(at(end), scrolled);
    }

    /// A placeholder in a field 100 wide. Where its text is and what it will be when something is typed; the caret; what is inside the borders.
    fn placeholder(multiline: bool, hint: &str, caret: f64, style: [f64; 4]) -> ([f32; 2], f32, [f32; 2]) {
        let [left, right, border, _] = style;
        let (mut app, field, wrapper, text) = edit_field(multiline, caret, style);
        app.ui.set_text(text, utf16(hint));
        app.layout(field as f64, 100., 30.);
        // without the focus it is where it will be with it
        let resting = app.ui.node_box(wrapper);
        let sid = app.edit_open(field as f64);
        app.layout(field as f64, 100., 30.);
        assert_eq!(app.ui.node_box(wrapper), resting);
        let line = app.ui.text_geometry(text).unwrap().0.paragraphs[0].lines[0].clone();
        let layer = app.edit.layers.last().unwrap().1;
        assert_eq!(layer.caretW, caret as f32);
        let x = resting[0] as f32;
        let width = app.ui.node_box(field)[2] as f32;
        app.edit.with_session(sid as u64, |c| c.insert(&utf16("k"), None, Origin::Ime));
        app.ui.set_text(text, utf16("k"));
        app.edit.close(field);
        app.layout(field as f64, 100., 30.);
        let moved = x - app.ui.node_box(wrapper)[0] as f32;
        let (b, at) = (border as f32, x + layer.caretX);
        assert!(at >= b && at + layer.caretW <= width - b, "{hint} {left} {right} {border}: the caret is cut off at {at} of {width}");
        ([x + line.x, x + line.x + line.width], moved, [at, at + layer.caretW])
    }

    #[test]
    fn the_caret_stands_in_the_padding_before_a_placeholder_that_stays_where_typed_text_begins() {
        const CENTER: f64 = 1.;
        const RIGHT: f64 = 2.;
        let near = |a: (f32, f32), b: (f32, f32)| (a.0 - b.0).abs() < 0.01 && (a.1 - b.1).abs() < 0.01;
        for multiline in [false, true] {
            // 2, 1 and 0.5 wide: at one, two and four device pixels to the point
            for caret in [2., 1., 0.5] {
                let (gap, pixel) = (caret as f32 * 1.5, caret as f32 / 2.);
                for (style, moves) in [
                    ([12., 12., 1., 0.], 0.),
                    ([36., 12., 1., 0.], 0.), // an icon is over the padding
                    ([12., 12., 1., CENTER], 0.),
                    ([0., 0., 0., CENTER], 0.),
                    ([f64::from(gap), 0., 0., 0.], 0.), // just enough
                    ([0., 0., 0., 0.], gap),
                    ([0., 0., 4., 0.], gap), // a border is no room
                    ([0.25, 0., 0., 0.], gap - 0.25), // only what is missing
                ] {
                    let (text, moved, at) = placeholder(multiline, "hint", caret, style);
                    let got = (moved, text[0] - at[1]);
                    assert!(near(got, (moves, pixel)), "{multiline} {caret} {style:?}: {got:?}, not {:?}", (moves, pixel));
                }
                for (style, moves) in [([12., 12., 1., RIGHT], 0.), ([12., 12., 1., 0.], 0.), ([0., 0., 0., RIGHT], -gap), ([0., 0.25, 4., RIGHT], 0.25 - gap)] {
                    let (text, moved, at) = placeholder(multiline, "שלום", caret, style);
                    let got = (moved, at[0] - text[1]);
                    assert!(near(got, (moves, pixel)), "from the right, {multiline} {caret} {style:?}: {got:?}, not {:?}", (moves, pixel));
                }
            }
        }
    }
}
