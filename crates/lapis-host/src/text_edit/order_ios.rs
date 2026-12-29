//! iOS: text typed after a touch or an Enter waits until TS has handled it (`edit_route` does the same for keys), and
//! then goes to the field that has the keyboard. UIKit types through the view that had it when the user typed.
//! What moves the caret (an arrow, a selection, a new composition) waits for text typed before it, as it does there, and
//! is for no other field.
use super::{answered, current, ios_handler, IosTextInputHandler};
use crate::keys::IN_BARRIER;
use std::collections::VecDeque;

pub(crate) type Edit = Box<dyn FnOnce(&dyn IosTextInputHandler, u64) + Send>;
struct Waiting {
    /// The session UIKit typed into.
    sid: u64,
    /// Only into that one.
    own: bool,
    /// Starts from the caret as it is shown.
    caret: bool,
    edit: Edit,
}
#[derive(Default)]
pub(crate) struct Order {
    seq: u64,
    /// The newest unanswered barrier.
    waits: Option<u64>,
    /// The barrier that typed text set.
    typed: Option<u64>,
    queue: VecDeque<Waiting>,
}

/// Input that can move the focus or the caret went to TS.
pub(crate) fn barrier() {
    set_barrier(false);
}
fn set_barrier(typed: bool) {
    let session = current();
    let token = {
        let mut o = session.edit.ios_order.lock();
        o.seq += 1;
        o.waits = Some(o.seq);
        o.typed = o.waits.filter(|_| typed);
        o.seq
    };
    crate::input::push_input(IN_BARRIER, 0, 0, token as f64, 0.);
    if typed { super::watch(token, super::PATIENCE); }
}

fn run(h: &dyn IosTextInputHandler, sid: u64, f: Edit) {
    f(h, sid);
    if h.take_unsettled(sid) {
        barrier();
    }
}

pub(crate) fn edit(h: &dyn IosTextInputHandler, sid: u64, f: Edit) {
    order(h, sid, false, f);
}
/// An edit that starts from the caret as it is shown.
pub(crate) fn edit_at_caret(h: &dyn IosTextInputHandler, sid: u64, f: Edit) {
    order(h, sid, true, f);
}
fn order(h: &dyn IosTextInputHandler, sid: u64, caret: bool, f: Edit) {
    let session = current();
    {
        let mut o = session.edit.ios_order.lock();
        if o.waits.is_some() || !o.queue.is_empty() {
            let own = o.typed.is_some();
            o.queue.push_back(Waiting { sid, own, caret, edit: f });
            return;
        }
    }
    if caret && h.take_typed(sid) {
        session.edit.ios_order.lock().queue.push_back(Waiting { sid, own: true, caret, edit: f });
        set_barrier(true);
        return;
    }
    run(h, sid, f);
}
/// UIKit selects by offsets into the text as it is shown. Behind typed text the range keeps its place until its turn.
pub(crate) fn select(h: &dyn IosTextInputHandler, sid: u64, s: i64, e: i64, affinity: u32) {
    let waits = current().edit.ios_order.lock().typed.is_some();
    if (waits || h.has_typed(sid)) && h.keep_range(sid, s, e, !waits) {
        edit_at_caret(h, sid, Box::new(move |h, now| if now == sid { h.select_kept(sid, affinity) }));
    } else {
        h.set_selected_range(sid, s, e, affinity);
    }
}

/// Replaces a range of the text UIKit sees now. If it has to wait, the range moves with the text; a range that was
/// itself changed meanwhile is left alone.
pub(crate) fn replace(h: &dyn IosTextInputHandler, sid: u64, start: i64, end: i64, text: Vec<u16>) {
    let whole = move |h: &dyn IosTextInputHandler| {
        let len = h.snapshot(sid)?.length;
        h.text_in_range(sid, 0, len)
    };
    let waits = {
        let session = current();
        let o = session.edit.ios_order.lock();
        o.waits.is_some() || !o.queue.is_empty()
    };
    let before = if waits { whole(h) } else { None };
    edit(h, sid, Box::new(move |h, now| {
        if now != sid { return; }
        let Some(before) = before else { return h.replace(sid, start, end, &text) };
        let range = usize::try_from(start.min(end)).ok().zip(usize::try_from(start.max(end)).ok());
        let r = range.zip(whole(h)).and_then(|((a, b), after)| crate::acp::follow(&before, &after, a..b));
        if let Some(r) = r { h.replace(sid, r.start as i64, r.end as i64, &text); }
    }));
}

/// On Main, after the pump moved the focus.
pub(crate) fn drain(h: &dyn IosTextInputHandler) {
    let session = current();
    let mut dropped = 0;
    loop {
        let Waiting { sid, own, caret, edit: f } = {
            let mut o = session.edit.ios_order.lock();
            o.waits = o.waits.filter(|t| *t > answered());
            if o.waits.is_some() {
                return;
            }
            o.typed = None;
            let Some(next) = o.queue.pop_front() else { break };
            next
        };
        if caret && h.take_typed(sid) {
            {
                let mut o = session.edit.ios_order.lock();
                o.queue.iter_mut().for_each(|w| w.own |= w.sid == sid);
                o.queue.push_front(Waiting { sid, own: true, caret, edit: f });
            }
            set_barrier(true);
            return;
        }
        let now = h.active();
        if own && now != sid {
            dropped += 1;
            continue;
        }
        // Its own field while that is still there, unless another one took the keyboard.
        match if now != 0 { now } else { sid } {
            to if h.snapshot(to).is_some() => run(h, to, f),
            _ => dropped += 1,
        }
    }
    if dropped > 0 && cfg!(debug_assertions) {
        eprintln!("lapis: {dropped} edits waited for the app, and then their text field did not have the focus");
    }
    debug_assert!(ios_handler().is_some());
}

#[cfg(test)]
mod tests {
    use super::super::{answer, set_ios_handler, LithEditSlot, LithEditSnapshot, LithTextTraits};
    use super::*;
    use crate::text_edit::ClauseStyle;
    use parking_lot::Mutex;
    use std::sync::{atomic::Ordering::Relaxed, Arc};

    /// Two fields; `1` has the keyboard first. An Enter leaves its paragraph to TS.
    #[derive(Default)]
    struct Fields(Mutex<(u64, [String; 2], bool)>, std::sync::atomic::AtomicBool);
    #[rustfmt::skip]
    impl IosTextInputHandler for Fields {
        fn active(&self) -> u64 { self.0.lock().0 }
        fn snapshot(&self, sid: u64) -> Option<LithEditSnapshot> {
            let length = self.0.lock().1.get((sid as usize).checked_sub(1)?)?.len() as i64;
            Some(LithEditSnapshot { length, ..Default::default() })
        }
        fn take_unsettled(&self, _: u64) -> bool { std::mem::take(&mut self.0.lock().2) }
        fn take_typed(&self, _: u64) -> bool { self.1.swap(false, Relaxed) }
        fn has_typed(&self, _: u64) -> bool { self.1.load(Relaxed) }
        fn keep_range(&self, _: u64, _: i64, _: i64, _: bool) -> bool { true }
        fn select_kept(&self, sid: u64, _: u32) { self.0.lock().1[sid as usize - 1].push('|'); }
        fn insert_text(&self, sid: u64, text: &[u16]) {
            let mut s = self.0.lock();
            if text == [10] { s.2 = true } else { s.1[sid as usize - 1].push_str(&String::from_utf16_lossy(text)); }
        }
        fn delete_backward(&self, sid: u64) { self.0.lock().1[sid as usize - 1].pop(); }
        fn text_in_range(&self, sid: u64, s: i64, e: i64) -> Option<Vec<u16>> {
            Some(self.0.lock().1[sid as usize - 1][s as usize..e as usize].encode_utf16().collect())
        }
        fn replace(&self, sid: u64, s: i64, e: i64, text: &[u16]) {
            self.0.lock().1[sid as usize - 1].replace_range(s as usize..e as usize, &String::from_utf16_lossy(text));
        }
        fn set_selected_range(&self, _: u64, _: i64, _: i64, _: u32) {}
        fn set_marked_text(&self, _: u64, _: &[u16], _: u64, _: u64, _: &[(u32, u32, ClauseStyle)]) {}
        fn unmark_text(&self, _: u64) {}
        fn set_text(&self, _: u64, _: &[u16]) {}
        fn navigation(&self, _: u64, _: &str, _: u32) -> bool { false }
        fn should_change_text(&self, _: u64, _: &[u16]) -> bool { true }
        fn position(&self, _: u64, p: i64, _: i64, _: i64) -> i64 { p }
        fn position_within(&self, _: u64, s: i64, _: i64, _: i64) -> i64 { s }
        fn extend(&self, _: u64, _: i64, _: i64) -> Option<(i64, i64)> { None }
        fn first_rect(&self, _: u64, _: i64, _: i64) -> Option<[f64; 4]> { None }
        fn caret_rect(&self, _: u64, _: i64) -> Option<[f64; 4]> { None }
        fn selection_rects(&self, _: u64, _: i64, _: i64) -> Vec<[f64; 6]> { vec![] }
        fn closest(&self, _: u64, _: f64, _: f64, _: Option<(i64, i64)>) -> Option<(i64, u32)> { None }
        fn character_range_at(&self, _: u64, _: f64, _: f64) -> Option<(i64, i64)> { None }
        fn can_perform(&self, _: u64, _: &str, _: bool) -> bool { false }
        fn perform(&self, _: u64, _: &str, _: Option<Vec<u16>>) -> bool { false }
        fn can_become_first_responder(&self, _: u64) -> bool { true }
        fn resigned(&self, _: u64) {}
        fn traits(&self, _: u64) -> Option<LithTextTraits> { None }
        fn password_rules(&self, _: u64) -> Vec<u16> { vec![] }
        fn pump(&self) {}
        fn layout(&self, _: &LithEditSlot) -> Option<[f64; 13]> { None }
        fn accept(&self, _: &LithEditSlot) -> bool { false }
    }

    /// LH-01: an autocorrection waits for the app, which puts a letter in front meanwhile.
    #[test]
    fn a_replacement_that_waited_finds_its_word_again() {
        crate::session::with(&Arc::new(Default::default()), || {
            let h = Arc::new(Fields(Mutex::new((1, ["abc".into(), String::new()], false)), Default::default()));
            set_ios_handler(Some(h.clone()));
            let settle = || {
                answer(crate::input::drain_inputs().into_iter().rfind(|e| e.kind == IN_BARRIER).unwrap().a as u64);
                drain(&*h);
            };
            barrier();
            replace(&*h, 1, 1, 2, vec![u16::from(b'B')]);
            h.0.lock().1[0] = "xabc".into();
            settle();
            assert_eq!(h.0.lock().1[0], "xaBc");
            barrier();
            replace(&*h, 1, 1, 3, vec![u16::from(b'-')]);
            h.0.lock().1[0] = "xZc".into();
            settle();
            assert_eq!(h.0.lock().1[0], "xZc", "the app changed that word itself");
            replace(&*h, 1, 0, 1, vec![]);
            assert_eq!(h.0.lock().1[0], "Zc");
            set_ios_handler(None);
        });
    }

    #[test]
    fn what_moves_the_caret_waits_for_typed_text_and_stays_with_its_field() {
        crate::session::with(&Arc::new(Default::default()), || {
            let h = Arc::new(Fields::default());
            h.0.lock().0 = 1;
            set_ios_handler(Some(h.clone()));
            let put = |s: &'static str, caret: bool| {
                let f: Edit = Box::new(move |h, sid| h.insert_text(sid, &s.encode_utf16().collect::<Vec<_>>()));
                if caret { edit_at_caret(&*h, 1, f) } else { edit(&*h, 1, f) }
            };
            let token = || crate::input::drain_inputs().into_iter().rfind(|e| e.kind == IN_BARRIER).map(|e| e.a as u64);
            put("a", false);
            h.1.store(true, Relaxed);
            put("<", true);
            select(&*h, 1, 0, 0, 0);
            put("b", false);
            drain(&*h);
            assert_eq!(h.0.lock().1[0], "a", "the text before them is not in the document");
            answer(token().unwrap());
            drain(&*h);
            assert_eq!(h.0.lock().1[0], "a<|b");
            // Another field took the keyboard: they are not for it.
            h.1.store(true, Relaxed);
            select(&*h, 1, 0, 0, 0);
            put("c", false);
            h.0.lock().0 = 2;
            answer(token().unwrap());
            drain(&*h);
            assert_eq!(h.0.lock().1, ["a<|b", ""]);
            set_ios_handler(None);
        });
    }
    #[test]
    fn text_after_a_touch_goes_to_the_field_the_touch_gave_the_keyboard_to() {
        crate::session::with(&Arc::new(Default::default()), || {
            let h = Arc::new(Fields(Mutex::new((1, Default::default(), false)), Default::default()));
            set_ios_handler(Some(h.clone()));
            let put = |s: &'static str| edit(&*h, 1, Box::new(move |h, sid| h.insert_text(sid, &s.encode_utf16().collect::<Vec<_>>())));
            let token = || crate::input::drain_inputs().into_iter().rfind(|e| e.kind == IN_BARRIER).map(|e| e.a as u64);
            put("a");
            assert_eq!((h.0.lock().1[0].as_str(), token()), ("a", None), "typing waits for nothing");
            barrier();
            put("b");
            edit(&*h, 1, Box::new(|h, sid| h.delete_backward(sid)));
            put("c");
            drain(&*h);
            assert_eq!(h.0.lock().1, ["a", ""]);
            h.0.lock().0 = 2;
            answer(token().unwrap());
            drain(&*h);
            assert_eq!(h.0.lock().1, ["a", "c"]);
            // Enter: what follows waits for the paragraph.
            put("\n");
            put("d");
            assert_eq!(h.0.lock().1[0], "a");
            answer(token().unwrap());
            drain(&*h);
            assert_eq!(h.0.lock().1, ["a", "cd"]);
            // No field took the keyboard: the text stays with its own.
            barrier();
            put("e");
            h.0.lock().0 = 0;
            answer(token().unwrap());
            drain(&*h);
            assert_eq!(h.0.lock().1, ["ae", "cd"]);
            set_ios_handler(None);
        });
    }
}
