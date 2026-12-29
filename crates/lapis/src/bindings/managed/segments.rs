use super::LapisCompositor;
use crate::segments::{EventSeg, UiCommitSeg};
use crate::wire::Mode;
use crate::segments::protocol::EditEvents;
use lith::SharedBytes;

const PAYLOAD: usize = 65536;

#[lith::methods]
impl LapisCompositor {
    pub fn ui_commit_buffer(&mut self) -> lith::Result<SharedBytes> {
        if self.ui_commit.is_none() {
            self.ui_commit = Some(UiCommitSeg::new(PAYLOAD)?);
        }
        Ok(self.ui_commit.as_ref().unwrap().buffer())
    }

    pub fn flush_chunk(&mut self, tx_id: u32, chunk_idx: u32, is_final: bool) -> lith::Result<bool> {
        let _scope = self.enter_host();
        let mut changes = self.ui_commit.as_mut().ok_or("lapis: UiCommitSeg not attached")?
            .receive(&self.ui, tx_id, chunk_idx, is_final)?;
        self.validate_edits(&changes.commands)?;
        let edits = changes.edit.is_some() || changes.traits.is_some() || !changes.commands.is_empty();
        let input = edits.then(|| self.input_target());
        // A field that cannot be configured fails the call, not the tree changes that came with it.
        let configured = changes.edit.take().map_or(Ok(()), |(node, flags, filters)| self.configure_field(node, flags, filters));
        if let Some((node, attrs)) = changes.traits.take() {
            self.edit.set_traits(node, attrs);
        }
        changes.apply(&mut self.ui);
        if let Some((full, root, focus)) = changes.semantics {
            self.apply_semantics(full, root, focus, changes.removed, changes.records);
        }
        let replied = if changes.commands.is_empty() { Ok(false) } else { self.apply_edits(changes.commands) };
        // The input method hears of it from the render worker, which sleeps while the window rests.
        if input.is_some_and(|before| before != self.input_target()) { self.host.repaint(); }
        configured?;
        replied
    }


    pub fn event_buffer(&mut self, edits: bool) -> lith::Result<SharedBytes> {
        if self.events.is_none() {
            self.events = Some(EventSeg::new(PAYLOAD)?);
        }
        let events = self.events.as_ref().unwrap();
        if edits { return events.edits.clone().ok_or_else(|| "lapis: no edit packet".into()); }
        Ok(events.buffer())
    }

    pub fn poll_event_segment(&mut self, session: f64) -> lith::Result<u32> {
        if session >= 0. {
            let _scope = self.enter_host();
            let sid = session as u64;
            let batch = if sid == 0 {
                self.edit.poll().map(EditEvents::from)
            } else {
                self.edit.paint.lock().counters.polls += 1;
                self.edit.main.lock().editable(sid).and_then(|(s, c)| s.poll(c))
                    .map(|b| EditEvents::surface(sid, b))
            };
            let Some(batch) = batch else { return Ok(0) };
            return self.events.as_mut().ok_or("lapis: missing event slot")?.publish_edits(batch);
        }
        #[cfg(feature = "os-tester")]
        let ui = self.inspect_host().ui::<crate::a11y::SessionUi>();
        #[cfg(feature = "os-tester")]
        ui.inspect.telemetry.begin_turn();
        let events = self.events.as_mut().ok_or("lapis: EventSeg not attached")?;
        if events.pending() != 0 { return events.publish(); }
        let mut left = events.capacity();
        #[cfg(feature = "inspect")]
        {
            self.inspect.drain_input(events);
            left -= events.pending();
        }
        let limit = if self.mode == Mode::Free { 64 } else { u32::MAX };
        let mut batch = self.event_batch;
        while left != 0 {
            let transport = self.transport_mut()?;
            let current = *batch.get_or_insert_with(|| transport.event_batch(limit));
            let Some(event) = transport.poll_batch(Some(current)) else {
                batch = None;
                break;
            };
            #[cfg(feature = "os-tester")]
            ui.inspect.telemetry.poll();
            self.events.as_mut().unwrap().push(event);
            left -= 1;
        }
        self.event_batch = batch;
        self.events.as_mut().unwrap().publish()
    }
}

impl LapisCompositor {
    /// The session that has the keyboard, and whether an input method may type in it.
    fn input_target(&self) -> (u64, u32, bool) {
        let main = self.edit.main.lock();
        let sid = main.surface.active;
        (sid, main.active(), main.platform.core(sid).is_some_and(|c| c.config().secure))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::segments::protocol::{EditCommand, EditKind, OpenKind, UiCommit, UiEvents, UiEventFlags};
    use lapis_edit::utf16;
    use EditKind::*;

    fn read(app: &mut LapisCompositor) -> EditEvents {
        let frame = app.event_buffer(false).unwrap();
        let schema = UiEvents::SCHEMA;
        let packet = frame.snapshot_segment_scrubbed(0, frame.len()-64, schema.magic_word(), schema.version(), &schema.kinds()).unwrap();
        let frame = UiEvents::decode(&packet).unwrap();
        assert!(UiEventFlags::HasEditEvents.in_mask(frame.flags));
        let slot = app.event_buffer(true).unwrap();
        let schema = EditEvents::SCHEMA;
        let packet = slot.snapshot_segment_scrubbed(0, slot.len()-64, schema.magic_word(), schema.version(), &schema.kinds()).unwrap();
        EditEvents::decode(&packet).unwrap()
    }

    fn row(kind: EditKind, target: f64, flags: u32) -> EditCommand {
        EditCommand { kind: kind as u32, target, flags, key: u32::MAX, value: u32::MAX, ..Default::default() }
    }

    fn submit(app: &mut LapisCompositor, commands: &[EditCommand], strings: &[&str]) -> EditEvents {
        let mut commit = UiCommit { last: 1, edit_commands: commands.to_vec(), ..Default::default() };
        for s in strings { commit.strings.push(s.as_bytes()); }
        app.ui_commit_buffer().unwrap().publish_segment(0, &commit.encode().unwrap()).unwrap();
        if app.flush_chunk(0, 0, true).unwrap() { read(app) } else { EditEvents::default() }
    }

    #[track_caller]
    fn drain(app: &mut LapisCompositor, sid: f64) -> EditEvents {
        assert_ne!(app.poll_event_segment(sid).unwrap(), 0);
        let batch = read(app);
        assert_eq!(app.poll_event_segment(sid).unwrap(), 0);
        batch
    }

    #[test]
    fn clipboard_write_returns_its_result_in_the_edit_packet() {
        let mut app = LapisCompositor::new();
        app.event_buffer(false).unwrap();
        let command = EditCommand { value: 0, ..row(Clipboard, 0., 0) };
        assert_eq!(submit(&mut app, &[command], &["paragraph"]).results, [1.]);
        assert_eq!(app.clipboard_read_text(), "paragraph");
    }

    #[test]
    fn attach_rejects_non_text_or_fractional_handles() {
        let mut app = LapisCompositor::new();
        let root = app.ui.create_element(7) as f64;
        let leaf = app.ui.create_text(vec![]);
        app.ui.insert(root as i64, leaf, 0);
        let leaf = leaf as f64;
        for anchor in [root, leaf + 0.5, 0.] {
            let command = EditCommand { anchor, ..row(Attach, root, 0) };
            let commit = UiCommit { last: 1, edit_commands: vec![command], ..Default::default() };
            app.ui_commit_buffer().unwrap().publish_segment(0, &commit.encode().unwrap()).unwrap();
            assert_eq!(app.flush_chunk(0, 0, true).unwrap_err().to_string(), "lapis: invalid UiCommitSeg", "{anchor}");
        }
        // The packet has one refusal text. The same row with a text leaf is accepted, so the anchor is what was refused.
        submit(&mut app, &[EditCommand { anchor: leaf, ..row(Attach, root, 0) }], &[]);
    }

    /// What the platform sees of a document that is only read: no text input to connect to, and nothing is pasted into it.
    #[test]
    fn a_document_opens_for_reading_only() {
        for (kind, active) in [(OpenKind::Document, 1), (OpenKind::ReadOnlyDocument, 2)] {
            let mut app = LapisCompositor::new();
            app.event_buffer(false).unwrap();
            let root = app.ui.create_element(1);
            let leaf = app.ui.create_text(utf16("abc"));
            app.ui.insert(root, leaf, 0);
            let sid = submit(&mut app, &[row(Open, root as f64, kind as u32)], &[]).results[0];
            submit(&mut app, &[row(Focus, sid, 1)], &[]);
            assert_eq!(app.edit.main.lock().active(), active);
            submit(&mut app, &[row(Transfer, sid, 0)], &[]);
            let mut main = app.edit.main.lock();
            let (s, c) = main.editable(sid as u64).unwrap();
            assert_eq!(s.poll(c).is_some_and(|b| !b.intents.is_empty()), active == 1);
        }
    }

    /// Nothing is drawn differently, but the input method must follow: the window may be at rest.
    #[test]
    fn a_change_of_focus_wakes_a_window_at_rest() {
        use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
        let mut app = LapisCompositor::new();
        app.event_buffer(false).unwrap();
        let root = app.ui.create_element(1);
        let leaf = app.ui.create_text(vec![]);
        app.ui.insert(root, leaf, 0);
        let sid = submit(&mut app, &[row(Open, root as f64, 0)], &[]).results[0];
        assert_ne!(sid, 0.);
        let wakes = std::sync::Arc::new(AtomicU32::new(0));
        let n = wakes.clone();
        app.host.set_wake(Some(std::sync::Arc::new(move || { n.fetch_add(1, Relaxed); })));
        for (command, expected) in [(row(Focus, sid, 1), 1), (row(Tick, sid, 0), 1), (row(Focus, sid, 1), 1), (row(Focus, sid, 0), 2)] {
            submit(&mut app, &[command], &[]);
            assert_eq!(wakes.load(Relaxed), expected, "{command:?}");
        }
    }

    #[test]
    fn input_textarea_and_document_share_edit_packets() {
        for kind in [7, 8, 1] {
            let mut app = LapisCompositor::new();
            app.event_buffer(false).unwrap();
            let root = app.ui.create_element(kind);
            let leaf = app.ui.create_text(vec![]);
            app.ui.insert(root, leaf, 0);
            let field = u32::from(kind != 1);
            if field != 0 {
                submit(&mut app, &[EditCommand { anchor: leaf as f64, ..row(Attach, root as f64, u32::from(kind == 8)) }], &[]);
            }
            let sid = submit(&mut app, &[row(Open, root as f64, field)], &[]).results[0];
            assert_ne!(sid, 0.);
            let stream = if field != 0 { 0. } else { sid };
            if field == 0 { submit(&mut app, &[row(Focus, sid, 1)], &[]); }
            let ime = EditCommand { value: 0, base_revision: 1., start: -1., end: -1., ..row(Ime, sid, field) };
            submit(&mut app, &[ime], &["a"]);
            let b = drain(&mut app, stream);
            assert_eq!(b.strings.item(b.mutations[0].text as usize), Some(&b"a"[..]));
            let key = EditCommand { key: 0, ..row(Key, sid, field) };
            assert_eq!(submit(&mut app, &[key], &["Backspace"]).results, [1.]);
            let b = drain(&mut app, stream);
            assert_eq!((b.mutations[0].start, b.mutations[0].end), (0, 1));
            submit(&mut app, &[EditCommand { base_revision: 0., anchor: 2., head: 2., ..ime }], &["ni"]);
            let b = drain(&mut app, stream);
            assert_eq!((b.batches[0].marked_start, b.batches[0].marked_end), (0, 2));
            submit(&mut app, &[ime], &["你"]);
            let b = drain(&mut app, stream);
            assert_eq!(b.strings.item(b.mutations[0].text as usize), Some("你".as_bytes()));
            let rev = b.batches[0].to_rev;
            if field == 0 {
                app.ui.set_text(leaf, utf16("你"));
                assert_eq!(submit(&mut app, &[EditCommand { anchor: root as f64, base_revision: rev, ..row(Commit, sid, 0) }], &[]).results, [1.]);
            } else {
                submit(&mut app, &[EditCommand { base_revision: rev, start: 1., end: 1., value: 0, ..row(Commit, sid, field) }], &["!"]);
                let echo = drain(&mut app, stream);
                assert_eq!(echo.acknowledgments[0].base_rev, rev);
                assert_eq!(echo.acknowledgments[0].status, 0);
            }
            // Race another local insertion against a controlled prefix change
            // based on the revision just before that insertion.
            let base = if field == 0 { rev } else { app.edit.main.lock().platform.core(sid as u64).unwrap().rev() as f64 };
            submit(&mut app, &[ime], &["x"]);
            drain(&mut app, stream);
            if field == 0 {
                app.ui.set_text(leaf, utf16("!你"));
                let commit = EditCommand { anchor: root as f64, base_revision: base, ..row(Commit, sid, 0) };
                assert_eq!(submit(&mut app, &[commit], &[]).results, [1.]);
            } else {
                let commit = EditCommand { base_revision: base, value: 0, ..row(Commit, sid, field) };
                submit(&mut app, &[commit], &["!"]);
                assert_eq!(drain(&mut app, stream).acknowledgments[0].status, 0);
            }
            let text = app.edit.main.lock().platform.core(sid as u64).unwrap().text();
            assert!(text.starts_with(&utf16("!你")) && text.contains(&('x' as u16)), "{text:?}");
            let item = row(Item, sid, 0);
            submit(&mut app, &[EditCommand { key: 0, value: 1, ..item }, EditCommand { key: 2, value: 3, ..item },
                row(Transfer, sid, 0)], &["text/html", "<b>界</b>", "text/plain", "界"]);
            let paste = drain(&mut app, stream);
            if field == 0 {
                assert_eq!(paste.intents[0].items, 2);
                assert_eq!(paste.strings.item(paste.transfers[1].data as usize), Some("界".as_bytes()));
            } else {
                assert_eq!(paste.strings.item(paste.mutations[0].text as usize), Some("界".as_bytes()));
            }
            for command in ["undo:", "redo:"] {
                submit(&mut app, &[EditCommand { base_revision: 4., ..ime }], &[command]);
                let event = drain(&mut app, stream);
                if field == 0 {
                    let name = if command == "undo:" { "historyUndo" } else { "historyRedo" };
                    assert_eq!(event.strings.item(event.intents[0].name as usize), Some(name.as_bytes()));
                } else {
                    assert!(!event.mutations.is_empty());
                }
            }
            submit(&mut app, &[row(Close, if field == 0 { sid } else { root as f64 }, field)], &[]);
            assert!(!app.edit.main.lock().platform.is_open(sid as u64));
        }
    }

    #[test]
    fn invalid_display_command_rejects_chunk_before_applying_tree_mutations() {
        use crate::segments::protocol::{NodeReference, Operation, OperationKind};
        use lith_core::sab::Handle;
        let mut app = LapisCompositor::new();
        let root = app.ui.create_element(1);
        let input = app.ui.create_element(7);
        let leaf = app.ui.create_text(vec![]);
        app.ui.insert(input, leaf, 0);
        let nh = |h: i64| {
            let n = crate::segments::NodeHandle::from_number(h as f64).unwrap();
            NodeReference { node: Handle { slot: n.slot(), generation: n.generation() } }
        };
        // Display on unattached `input` paired with Insert(root, input): neither must take effect.
        let mut bad = UiCommit {
            last: 1,
            handles: vec![nh(root), nh(input)],
            operations: vec![Operation { kind: OperationKind::Insert as u32, target: 0, argument: 1, auxiliary: u32::MAX }],
            edit_commands: vec![EditCommand { value: 0, ..row(Display, input as f64, 0) }],
            ..Default::default()
        };
        bad.strings.push(b"hello");
        app.ui_commit_buffer().unwrap().publish_segment(0, &bad.encode().unwrap()).unwrap();
        assert!(app.flush_chunk(0, 0, true).is_err());
        assert_eq!(app.ui.parent(input), 0, "tree mutation must not have been applied");

        // Same chunk with Attach preceding Display succeeds atomically.
        let mut good = UiCommit {
            last: 1,
            handles: vec![nh(root), nh(input)],
            operations: vec![Operation { kind: OperationKind::Insert as u32, target: 0, argument: 1, auxiliary: u32::MAX }],
            edit_commands: vec![
                EditCommand { anchor: leaf as f64, ..row(Attach, input as f64, 0) },
                EditCommand { value: 0, ..row(Display, input as f64, 0) },
            ],
            ..Default::default()
        };
        good.strings.push(b"hello");
        app.ui_commit_buffer().unwrap().publish_segment(0, &good.encode().unwrap()).unwrap();
        app.flush_chunk(0, 0, true).unwrap();
        assert_eq!(app.ui.parent(input), root);
        assert_eq!(app.ui.text(leaf), utf16("hello"));
    }
}
