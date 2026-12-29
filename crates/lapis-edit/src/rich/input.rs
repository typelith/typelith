use super::*;
use crate::{
    clipboard::Clipboard,
    keymap::{self, Command, KeyFlavor, Outcome},
    surface::Effect,
    Direction, Granularity,
};

impl Editable {
    pub fn local_cut(&self) -> bool {
        !self.rules.ssot && self.rules.key("x", keymap::META) != Some(false)
            && self.rules.key("x", keymap::CTRL) != Some(false)
    }
    pub(crate) fn before(&mut self, c: &EditCore, input_type: &'static str, data: Option<String>) {
        let range = match self.selection(c) {
            SurfaceSelection::Text { anchor, head } => Some([anchor, head]),
            _ => None,
        };
        self.push_intent(Intent::BeforeInput {
            input_type,
            data,
            range,
        })
    }
    /// An edit that says itself what it is about. Its range goes to the editor as it is; a range that no text leaf has is
    /// refused, and never becomes the selection.
    pub(crate) fn before_at(&mut self, input_type: &'static str, data: Option<String>, r: Range<u32>) {
        let prefer = if r.is_empty() { self.prefer } else { 0 };
        if let (Some(a), Some(b)) = (self.index.point(r.start, prefer), self.index.point(r.end, prefer)) {
            self.push_intent(Intent::BeforeInput { input_type, data, range: Some([a, b]) })
        }
    }
    pub(crate) fn accepts(&self, c: &EditCore, r: Range<u32>) -> bool {
        self.node.is_none()
            && self.index.local(r, self.prefer).is_some()
            && matches!(self.selection(c),SurfaceSelection::Text{anchor,head} if anchor.leaf==head.leaf)
    }
    fn command(&mut self, c: &mut EditCore, cmd: &Command, cb: &mut dyn Clipboard) -> bool {
        match cmd {
            // The core refuses it, and the editor is not asked.
            _ if c.config().read_only && cmd.edits() => return keymap::apply(c, cmd, cb) == Outcome::Handled,
            Command::InsertNewline if !c.has_marked_text() => {
                self.before(c, "insertParagraph", None)
            }
            Command::Delete { dir, gran } if !c.has_marked_text() => {
                let backwards = matches!(dir, Direction::Backward | Direction::Up);
                let text = c.text();
                let (r, it) = c.deletion(&text, backwards, *gran, true);
                let mut r = EditCore::align_range_in(&text, r);
                let whole_line = !matches!(gran, Granularity::Character | Granularity::Word) && c.selection().is_collapsed();
                if whole_line && (self.rules.ssot || !self.accepts(c, r.clone())) {
                    self.before_at(it.name(), None, r);
                    return true;
                }
                if self.rules.ssot {
                    self.before(c, it.name(), None);
                    return true;
                }
                if backwards && *gran == Granularity::Character && c.selection().is_collapsed() && !self.rules.suppress_pairs {
                    let p = c.selection().focus as usize;
                    for (left, right) in &self.rules.pairs {
                        if text[..p].ends_with(left) && text[p..].starts_with(right) {
                            r = (p-left.len()) as u32..(p+right.len()) as u32;
                            break;
                        }
                    }
                }
                let crosses_edge = matches!(self.selection(c),SurfaceSelection::Text{anchor,head}
                    if anchor==head && self.index.local(r.clone(),self.prefer).is_none_or(|(leaf,_)|leaf!=head.leaf));
                if r.is_empty() || crosses_edge || !self.accepts(c, r.clone()) {
                    self.before(c, it.name(), None)
                } else {
                    c.delete_span(r, it, *gran, backwards, Origin::Key)
                }
            }
            Command::Paste => self.transfer(
                false,
                cb.read_text()
                    .map(|t| TransferItem {
                        mime: "text/plain".into(),
                        data: String::from_utf16_lossy(&t),
                    })
                    .into_iter()
                    .collect(),
            ),
            Command::Copy
                if self.rules.ssot
                    || self.rules.keys.get(&("c".into(), 8)) == Some(&false)
                    || self.rules.keys.get(&("c".into(), 2)) == Some(&false) =>
            {
                self.push_intent(Intent::Key {
                    key: "c".into(),
                    code: "KeyC".into(),
                    mods: 8,
                });
                return true;
            }
            Command::Cut => {
                if self.local_cut() {
                    let text = c.copy_text(None);
                    if !text.is_empty() && !cb.write_text(&text) { return true; }
                }
                self.before(c, "deleteByCut", None)
            }
            Command::Undo => self.before(c, "historyUndo", None),
            Command::Redo => self.before(c, "historyRedo", None),
            Command::Yank => self.before(c, "insertFromYank", None),
            Command::Transpose => self.before(c, "insertTranspose", None),
            Command::InsertTab => self.before(c, "insertText", Some("\t".into())),
            Command::InsertBacktab => {
                self.push_intent(Intent::Key { key: "Tab".into(), code: "Tab".into(), mods: keymap::SHIFT });
                return true;
            }
            Command::SelectAll
                if self.rules.ssot
                    || self.rules.keys.get(&("a".into(), 8)) == Some(&false)
                    || self.rules.keys.get(&("a".into(), 2)) == Some(&false) =>
            {
                self.push_intent(Intent::Key {
                    key: "a".into(),
                    code: "KeyA".into(),
                    mods: 8,
                });
                return true;
            }
            // The surface may have only a part of the document; whoever has all of it moves the selection.
            Command::Move { dir, gran: Granularity::Document, extend, .. } if self.rules.ssot && !c.has_marked_text() => {
                let key = if matches!(dir, Direction::Backward | Direction::Up) { "Home" } else { "End" };
                self.push_intent(Intent::Key {
                    key: key.into(),
                    code: key.into(),
                    mods: keymap::CTRL | if *extend { keymap::SHIFT } else { 0 },
                });
                return true;
            }
            Command::Move {
                dir,
                gran: Granularity::Character,
                extend: false,
                ..
            } if c.selection().is_collapsed() => {
                let p = c.selection().focus;
                let i = self.index.runs.partition_point(|r| r.para_off + r.len <= p);
                let k = if *dir == Direction::Backward {
                    i.checked_sub(1)
                } else {
                    Some(i)
                };
                if let Some(RunMap {
                    kind: RunKind::Atomic { node },
                    para_off,
                    ..
                }) = k.and_then(|j| self.index.runs.get(j)).filter(|r| {
                    if matches!(r.kind, RunKind::Atomic { node } if self.index.breaks.contains(&node)) {
                        false
                    } else if *dir == Direction::Backward {
                        r.para_off + 1 == p
                    } else {
                        r.para_off == p
                    }
                }) {
                    let id = *node;
                    let start = *para_off;
                    c.set_selection(start, start + 1, Affinity::Downstream, Origin::Key);
                    self.capture(c);
                    self.node = Some(id);
                    return true;
                }
                keymap::apply(c, cmd, cb);
            }
            _ => {
                if keymap::apply(c, cmd, cb) == Outcome::Unhandled {
                    return false;
                }
            }
        }
        self.capture(c);
        true
    }
}
impl MainEditState {
    /// The line breaks that stay behind a word over several leaves are a part of what the input method has written. In a
    /// range that it gives, they are left out.
    pub(crate) fn written(&mut self, repl: Option<Range<u32>>) -> Option<Range<u32>> {
        let r = repl?;
        let Some((s, c)) = self.editable(self.surface.active) else { return Some(r) };
        match c.marked_range() {
            Some(m) if s.apart.is_some() && r.start >= m.start && r.end > m.end && !c.beyond_composition(r.end) => {
                Some(r.start.min(m.end)..m.end)
            }
            _ => Some(r),
        }
    }
    /// Where a preedit goes in a document. A range of several leaves is replaced as one composition, which then has no range
    /// of its own. False: it cannot be shown there. The document stays as it is; the word itself comes as typed text.
    pub(crate) fn preedit_place(&mut self, text: &[u16], repl: &mut Option<Range<u32>>) -> bool {
        let Some((s, c)) = self.editable(self.surface.active) else {
            return true;
        };
        if c.config().read_only || matches!(text, [10 | 13]) {
            return true;
        }
        let target = repl.clone().or_else(|| c.marked_range()).unwrap_or_else(|| c.insertion_range());
        if text.iter().any(|u| matches!(u, 10 | 13)) {
            self.surface.handled = true;
            return false;
        }
        let target = EditCore::align_range_in(&c.text(), target);
        if s.accepts(c, target.clone()) {
            return true;
        }
        if c.has_marked_text() {
            c.unmark();
            s.capture(c);
        }
        let open = s.open_across(c, target);
        self.surface.handled = true;
        if open {
            *repl = None;
            self.surface.push_effect(Effect::InvalidateCoordinates);
        }
        open
    }
    pub(crate) fn rich_insert(
        &mut self,
        text: &[u16],
        repl: Option<Range<u32>>,
        preedit: bool,
    ) -> bool {
        let Some((s, c)) = self.editable(self.surface.active) else {
            return false;
        };
        if c.config().read_only { return false; }
        let repl = repl.map(|r| EditCore::align_range_in(&c.text(), r));
        // Text for another place than the selection: an autocorrection, an accent of a key that is held.
        let elsewhere = repl.clone().filter(|r| *r != c.selection().range());
        let data = || Some(String::from_utf16_lossy(text));
        // Return on a phone's keyboard comes as the text of a line break.
        let kind = match (text, preedit) {
            ([10 | 13], _) => "insertParagraph",
            (_, true) => "insertCompositionText",
            _ => "insertText",
        };
        if s.rules.ssot && !preedit && !c.has_marked_text() {
            match elsewhere {
                Some(r) => s.before_at("insertReplacementText", data(), r),
                None => s.before(c, kind, data()),
            }
            self.surface.handled = true;
            return true;
        }
        let target = repl
            .clone()
            .or_else(|| c.marked_range())
            .unwrap_or_else(|| c.insertion_range());
        let remote = !s.accepts(c, target.clone()) || text.iter().any(|u| matches!(u, 10 | 13));
        if let Some(r) = elsewhere.filter(|_| remote) {
            s.before_at(if preedit { "insertCompositionText" } else { "insertReplacementText" }, data(), r);
        } else if remote {
            s.before(c, kind, data());
        } else if !preedit
            && !c.has_marked_text()
            && repl.is_none()
            && c.selection().is_collapsed()
            && !s.rules.suppress_pairs
            && s.rules.pairs.values().any(|right| right == text)
            && c.substring(target.start..(target.start + text.len() as u32).min(c.len())) == text
        {
            let p = target.start + text.len() as u32;
            c.set_selection(p, p, Affinity::Downstream, Origin::Key);
            s.capture(c);
        } else if !preedit
            && !c.has_marked_text()
            && repl.is_none()
            && c.selection().is_collapsed()
            && !s.rules.suppress_pairs
            && s.rules.pairs.contains_key(text)
        {
            let mut pair = text.to_vec();
            pair.extend(&s.rules.pairs[text]);
            let p = target.start + text.len() as u32;
            c.insert(&pair, None, Origin::Key);
            c.set_selection(p, p, Affinity::Downstream, Origin::Key);
            s.capture(c);
        } else {
            return false;
        }
        self.surface.handled = true;
        true
    }
    pub fn surface_key(&mut self, key: &str, code: &str, mods: u32, flavor: KeyFlavor) -> bool {
        self.surface_key_with(key, code, mods, flavor, None)
    }
    pub fn surface_key_with(
        &mut self,
        key: &str,
        code: &str,
        mods: u32,
        flavor: KeyFlavor,
        clipboard: Option<&mut dyn Clipboard>,
    ) -> bool {
        let sid = self.surface.active;
        let Some(s) = self.platform.sessions.get_mut(sid).and_then(|s| s.surface.document_mut()) else {
            return false;
        };
        let name = keymap::latin_key(key, code, mods);
        let cmd = keymap::command_for_key(name, mods, flavor);
        let local = s
            .rules
            .key(name, mods)
            .unwrap_or(!matches!(
                cmd,
                None | Some(Command::Undo | Command::Redo | Command::InsertTab | Command::InsertBacktab)
            ));
        if local && cmd.is_some() {
            return self.apply_command(cmd, clipboard);
        }
        s.push_intent(Intent::Key {
            key: key.into(),
            code: code.into(),
            mods,
        });
        self.surface.handled = true;
        true
    }
    pub(crate) fn rich_command(&mut self, cmd: &Command, cb: Option<&mut dyn Clipboard>) -> bool {
        if let Command::Insert(text) = cmd {
            self.insert_text(text, u64::MAX, 0);
            return true;
        }
        let sid = self.surface.active;
        let mut memory = std::mem::take(&mut self.platform.clipboard);
        let done = self.editable(sid).is_some_and(|(s, c)| match cb {
            Some(clipboard) => s.command(c, cmd, clipboard),
            None => s.command(c, cmd, &mut memory),
        });
        self.platform.clipboard = memory;
        done
    }
}
