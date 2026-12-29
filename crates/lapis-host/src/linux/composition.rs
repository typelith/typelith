//! A composition that the app ends by itself: the user presses elsewhere, or the field loses the focus. The text stays as it
//! was shown, and the input method must forget its keys. The app writes, so what the input method commits of the same
//! composition is dropped, whether that was on its way already or comes of the reset. Some engines commit on a reset,
//! others only clear. A reset has a number, and the protocol's client knows which events are from before it.
use crate::text_edit::{TextInputHandler, NOT_FOUND};

struct Drawn {
    editor: u64,
    base: u64,
    text: Vec<u16>,
}

#[derive(Default)]
pub(super) struct Composition {
    /// What the input method drew, while it is still in the text.
    drawn: Option<Drawn>,
    /// Text of a composition that the app wrote, and the reset that is about it.
    written: Option<(u32, Vec<u16>)>,
    /// The input method cleared the composition that `written` is about.
    cleared: bool,
}

fn marked(h: &dyn TextInputHandler) -> Option<(u64, Vec<u16>)> {
    let (base, len) = Some(h.marked_range()).filter(|(base, _)| *base != NOT_FOUND)?;
    h.substring(base, len).map(|(text, _)| (base, text))
}

impl Composition {
    pub(super) fn shown(&self) -> bool {
        self.drawn.is_some()
    }
    /// The input method changes the text now.
    pub(super) fn changes(&mut self, draws: bool) {
        self.drawn = None;
        if draws { self.written = None; }
    }
    /// The input method has drawn. `went_on`: a composition that was in the text already is now this one, at this place. If it
    /// is none any more, the app has ended it just now: it runs on another thread. A text that never was one is no
    /// composition that ended: some editors only type it.
    pub(super) fn draw(&mut self, h: &dyn TextInputHandler, went_on: Option<(u64, Vec<u16>)>) {
        self.drawn = marked(h).or(went_on).filter(|(_, text)| !text.is_empty())
            .map(|(base, text)| Drawn { editor: h.active_session(), base, text });
    }
    /// Whether the app ended the composition. `h`: the field that has the focus. `reset`: the number of the reset to come.
    /// `gone`: whether it has ended too when its text is not there any more. An app that is busy and draws its text anew can
    /// take it out for a moment; an input method that draws all of it with each key brings it back, and a reset loses it.
    pub(super) fn ended(&mut self, h: Option<&dyn TextInputHandler>, reset: u32, gone: bool) -> bool {
        let Some(d) = self.drawn.take() else { return false };
        let h = h.filter(|h| h.active_session() == d.editor);
        if let Some((h, (base, text))) = h.and_then(|h| Some((h, marked(h)?))) {
            self.drawn = Some(Drawn { editor: h.active_session(), base, text });
            return false;
        }
        self.cleared = false;
        // A field keeps the text when it loses the focus. In the field that still has it, the app may have taken it out.
        // What was typed before it can have moved it.
        let len = d.text.len() as u64;
        let kept = h.is_none_or(|h| [Some(d.base), h.selected_range().0.checked_sub(len)].into_iter().flatten()
            .any(|at| h.substring(at, len).is_some_and(|(t, _)| t == d.text)));
        if !kept && !gone { return false; }
        self.written = kept.then_some((reset, d.text));
        true
    }
    /// Reset `reset` is about the text of the last one too.
    pub(super) fn renumber(&mut self, reset: u32) {
        if let Some((n, _)) = &mut self.written { *n = reset; }
        self.cleared = false;
    }
    /// The input method drew something from before the reset.
    pub(super) fn skip(&mut self, empty: bool) {
        // Cleared and drawn again: the next commit is of a composition that the app has not written.
        if !empty && self.cleared { self.written = None; }
        self.cleared |= empty;
    }
    /// What to insert for a commit. `before`: whether it is from before a reset. `late`: whether it can still come of that reset.
    pub(super) fn commit(&mut self, text: Vec<u16>, before: impl Fn(u32) -> bool, late: impl Fn(u32) -> bool) -> Vec<u16> {
        // Nothing yet: the commit can come in the next batch.
        if text.is_empty() { return text; }
        // Keys that came after the reset can commit too: then only the same text is the same composition.
        let again = |(reset, mine): &mut (u32, Vec<u16>)| before(*reset) || late(*reset) && text.starts_with(mine);
        match self.written.take_if(again) {
            // Keys after the last one that was shown can be in the same commit.
            Some((_, mine)) => text.strip_prefix(&mine[..]).map(<[u16]>::to_vec).unwrap_or_default(),
            None => text,
        }
    }
}

/// The window lost the keyboard in the middle of a composition: its text stays, as in a field that loses the focus.
/// `over`: called before that. The input method knows already, and no reset is to follow.
pub(crate) fn keep(router: &super::ime::Router, over: impl FnOnce() + Send + 'static) {
    let Some(editor) = crate::text_edit::handler().filter(|h| super::ime::wants_ime(Some(&**h))).map(|h| h.active_session()) else { return };
    // In its turn: what the input method drew last may still wait for the app.
    router.ime_more(false, move |h| if h.active_session() == editor && h.has_marked_text() {
        over();
        h.unmark_text();
    });
}
