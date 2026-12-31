//! TC-A0, inspected programs only. T1 dispatches input through EventSeg. The
//! barrier opens only after T1 has drained it and T0 has presented that scene.
use super::cursor::{self, CursorState};
use super::{DomSnapshot, Inspect, Provider, Shared, ui};
use crate::{backend::Backend, wire::Event};
use accesskit::Action;
use lith_inspector::{Fields, Value, value};
use parking_lot::{Condvar, Mutex};
use std::time::Duration;

#[derive(Default)]
pub(super) struct Control {
    state: Mutex<State>,
    capture: Mutex<Capture>,
    captured: Condvar,
}

/// One picture on its way from T0 to the command that waits for it. No channel: its functions are the same code as those of the
/// program's channels, and the compiler would keep them under the name of this one.
#[derive(Default)]
enum Capture {
    #[default]
    Idle,
    Wanted,
    /// T0 reads the pixels. A command that gave up has left `Idle` or a new `Wanted` here, and gets nothing.
    Taken,
    Done(Result<Image, String>),
}

#[derive(Default)]
struct State {
    frame: u64,
    input: Vec<Event>,
    pending: Option<Barrier>,
}

enum Barrier {
    /// T0 is still playing a drag; nothing reaches T1 as input until it is done.
    Drag,
    Input,
    Commit,
    Present(u64),
}

impl Control {
    pub(super) fn has_pending(&self) -> bool {
        if matches!(*self.capture.lock(), Capture::Wanted) { return true; }
        let s = self.state.lock();
        !s.input.is_empty() || s.pending.is_some()
    }
    pub(super) fn frame(&self) -> u64 {
        self.state.lock().frame
    }
    /// T0 emitted the last drag sample: from here the ordinary Input -> Commit -> Present barrier applies.
    pub(super) fn drag_done(&self) {
        let mut state = self.state.lock();
        if matches!(state.pending, Some(Barrier::Drag)) {
            state.pending = Some(Barrier::Input);
        }
    }
}

impl Inspect {
    pub(super) fn drain_input(&self, events: &mut crate::segments::EventSeg) {
        let Some(live) = self.watched() else { return };
        let mut state = live.shared.control.state.lock();
        if matches!(state.pending, Some(Barrier::Input)) {
            for event in state.input.drain(..) {
                events.push(event);
            }
            state.pending = Some(Barrier::Commit);
        }
    }

    pub(super) fn commit_shown(&self, seq: u64) {
        let Some(live) = self.watched() else { return };
        let mut state = live.shared.control.state.lock();
        if matches!(state.pending, Some(Barrier::Commit)) {
            state.pending = Some(Barrier::Present(seq));
        }
    }
}

impl Shared {
    pub(crate) fn capture_pending(&self) -> bool {
        matches!(*self.control.capture.lock(), Capture::Wanted)
    }

    /// A click or a key waits to be shown: a window that is not seen draws the frame off screen for it.
    pub(crate) fn present_pending(&self) -> bool {
        matches!(self.control.state.lock().pending, Some(Barrier::Present(_)))
    }

    pub(crate) fn presented(&self, seq: u64, scale: f64, readback: bool, backend: &mut Backend) {
        self.record.set_seq(seq);
        let mut state = self.control.state.lock();
        if matches!(state.pending, Some(Barrier::Present(goal)) if seq >= goal) {
            state.pending = None;
        }
        if state.pending.is_none() {
            state.frame += 1;
        }
        drop(state);
        if !readback { return }
        let mut capture = self.control.capture.lock();
        if matches!(*capture, Capture::Wanted) {
            *capture = Capture::Taken;
            drop(capture);
            let (w, h) = backend.size();
            let pixels = backend.read_back();
            let image = if w <= 0 || h <= 0 || (w as usize).checked_mul(h as usize) != Some(pixels.len()) {
                Err("No readable framebuffer".into())
            } else {
                Ok(Image { w: w as usize, h: h as usize, pixels: pixels.to_vec(), scale, cursor: self.cursor() })
            };
            let mut capture = self.control.capture.lock();
            if matches!(*capture, Capture::Taken) {
                *capture = Capture::Done(image);
                self.control.captured.notify_all();
            }
        }
    }
}

struct Image {
    w: usize,
    h: usize,
    pixels: Vec<u32>,
    scale: f64,
    /// The cursor when the pixels were read back.
    cursor: CursorState,
}

impl Image {
    /// FNV-1a over what the PNG will show (pixels, then the cursor when it is painted), so the host can tell
    /// whether two screenshots differ without hashing a PNG in its own language.
    fn digest(&self, draw_cursor: bool) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let mut mix = |v: u64| { h = (h ^ v).wrapping_mul(0x0000_0100_0000_01b3); };
        mix((self.w as u64) << 32 | self.h as u64);
        for &p in &self.pixels {
            mix(u64::from(p));
        }
        if draw_cursor {
            let c = &self.cursor;
            mix(c.x.to_bits());
            mix(c.y.to_bits());
            mix(c.source as u64 | (c.shape as u64) << 8 | u64::from(c.pressed) << 16);
        }
        h
    }

    /// `draw_cursor`: readback has no hardware cursor, so the winner of the arbitration is painted before encoding.
    fn png(mut self, crop: Option<[f64; 4]>, draw_cursor: bool) -> Result<Vec<u8>, String> {
        if draw_cursor {
            cursor::draw(&mut self.pixels, self.w, self.h, self.scale, &self.cursor);
        }
        let Some([x, y, w, h]) = crop else {
            return Ok(crate::png::encode(&self.pixels, self.w as u32, self.h as u32));
        };
        let left = (x * self.scale).floor() as usize;
        let top = (y * self.scale).floor() as usize;
        let right = (((x + w) * self.scale).ceil() as usize).min(self.w);
        let bottom = (((y + h) * self.scale).ceil() as usize).min(self.h);
        if left >= right || top >= bottom {
            return Err("Node outside framebuffer".into());
        }
        let mut pixels = Vec::with_capacity((bottom - top) * (right - left));
        for row in top..bottom {
            pixels.extend_from_slice(&self.pixels[row*self.w+left..row*self.w+right]);
        }
        Ok(crate::png::encode(&pixels, (right - left) as u32, (bottom - top) as u32))
    }
}

// Same named keys as the platformKey decoder in packages/lapis/src/host/native/app.ts.
fn key_id(text: &str) -> Option<u32> {
    let mut chars = text.chars();
    let first = chars.next()?;
    if chars.next().is_none() { return Some(first as u32); }
    lapis_host::NAMED_KEYS.iter().position(|&key| key == text).map(|n| 0x110000 + n as u32)
}

impl Provider {
    pub(super) fn screenshot(&self, p: &ui::Value<'_>) -> Result<Value, String> {
        let crop = if let Some(id) = p.get("backendNodeId") {
            Some(self.rect()(id.as_u64().ok_or("Expected backendNodeId")?).ok_or("Missing geometry")?)
        } else { None };
        // Wall clock when this command reached the handler, and how long T0 took to present a frame with readback: the
        // host tells queueing in the target from presenter wait from transport.
        let handled = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.);
        let began = std::time::Instant::now();
        let control = &self.shared.control;
        *control.capture.lock() = Capture::Wanted;
        self.shared.wake();
        let mut capture = control.capture.lock();
        control.captured.wait_while_for(&mut capture, |c| !matches!(c, Capture::Done(_)), Duration::from_secs(2));
        let Capture::Done(image) = std::mem::take(&mut *capture) else { return Err("No frame presented for screenshot".into()) };
        drop(capture);
        let image = image?;
        let cursor = image.cursor.value();
        let draw = p.field("cursor").as_bool().unwrap_or(true);
        let waited = began.elapsed().as_secs_f64() * 1000.;
        let hash = format!("{:016x}", image.digest(draw));
        let png = image.png(crop, draw)?;
        // Leave space for the authenticated reply envelope. An oversize
        // write would otherwise tear down the entire isolate connection.
        if png.len() > lith_inspector::dev::MAX_BODY - 1024 {
            return Err("Screenshot exceeds one transport frame. Capture a smaller node.".into());
        }
        Ok(Value::Map(vec![("data".into(), Value::Bytes(png.into())), ("cursor".into(), cursor), ("hash".into(), Value::Text(hash.into())),
            ("handledAt".into(), Value::Float(handled)), ("waitedMs".into(), Value::Float(waited)),
            ("doneAt".into(), Value::Float(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.)))]))
    }

    pub(super) fn interact(&self, snapshot: &DomSnapshot, p: &ui::Value<'_>) -> Result<Value, String> {
        let action = p.field("action").as_str();
        let target = || {
            let h = p.field("backendNodeId").as_u64().ok_or("Expected backendNodeId")?;
            snapshot.nodes.get(&h).map(|n| (h, n)).ok_or("Node retired")
        };
        let text = || p.field("value").as_str().ok_or("Expected value");
        let center = |h: u64| {
            let [x, y, w, h] = self.rect()(h).ok_or("Missing geometry")?;
            if w <= 0. || h <= 0. { return Err("Node not visible"); }
            Ok((x + w/2., y + h/2.))
        };
        let at = |x: &str, y: &str| -> Result<(f64, f64), String> {
            let f = |k: &str| p.field(k).as_f64().filter(|v| v.is_finite()).ok_or_else(|| format!("Expected {k}"));
            Ok((f(x)?, f(y)?))
        };
        let mut state = self.shared.control.state.lock();
        if state.pending.is_some() { return Err("Previous interaction outstanding".into()); }
        // One pointer sample through the same Input -> Commit -> Present barrier as a click.
        let sample = |state: &mut State, kind: u32, x: f64, y: f64| {
            state.input.push(Event { kind, a: x, b: y, ..Default::default() });
            self.shared.inject(crate::wire::PointerPhase::Move, x, y);
        };
        match action {
            Some("click") => {
                // By window point (replay) or by node centre.
                let (a, b) = if p.field("x").as_f64().is_some() { at("x", "y")? } else { center(target()?.0)? };
                for kind in [16, 17, 18] {
                    state.input.push(Event { kind, a, b, ..Default::default() });
                }
                self.shared.inject(crate::wire::PointerPhase::Move, a, b);
            }
            Some("hover") => {
                let (x, y) = center(target()?.0)?;
                sample(&mut state, 16, x, y);
            }
            Some("move") => {
                let (x, y) = at("x", "y")?;
                sample(&mut state, 16, x, y);
            }
            // Platform backends report the pointer leaving the window as a move to a negative point (x11 LeaveNotify, wayland, win32).
            Some("hoverOut") => {
                state.input.push(Event { kind: 16, a: -1., b: -1., ..Default::default() });
                self.shared.arbiter.lock().inject_out();
            }
            Some("drag") => {
                let (from, to) = (at("x1", "y1")?, at("x2", "y2")?);
                let ms = p.field("ms").as_f64().unwrap_or(250.);
                // T0 plays press, moves and release on its clock through the gesture track; T1 hears them as platform events.
                *self.shared.drag.lock() = Some(cursor::Drag::new(from, to, ms));
                state.pending = Some(Barrier::Drag);
                return Ok(value!({"frame":state.frame + 1}));
            }
            // A raw key event as T1 hears it (replay of a person's keys): kind 20 down / 21 up, key id, modifiers + routing flags.
            Some("key") => {
                let kind = p.field("kind").as_u64().filter(|k| matches!(k, 20 | 21)).ok_or("Expected kind 20 or 21")? as u32;
                let id = p.field("id").as_u64().ok_or("Expected id")? as u32;
                let seq = p.field("flags").as_u64().unwrap_or(0) as u32;
                state.input.push(Event { kind, id, seq, ..Default::default() });
            }
            Some("fill") => {
                use crate::ui::tree::{K_INPUT, K_TEXTAREA};
                let (h, node) = target()?;
                if !matches!(node.kind, K_INPUT | K_TEXTAREA) { return Err("Expected editable field".into()); }
                state.input.push(self.a11y.inspect_action(h, Action::SetValue, Some(text()?)).ok_or("No field target")?);
            }
            Some("press") => {
                let (h, _) = target()?;
                let id = key_id(text()?).ok_or("Unknown key")?;
                state.input.push(self.a11y.inspect_action(h, Action::Focus, None).ok_or("No focus target")?);
                for kind in [20, 21] {
                    state.input.push(Event { kind, id, ..Default::default() });
                }
            }
            Some("scroll") => {
                let (x, y) = center(target()?.0)?;
                let dy = text()?.parse::<f64>().ok().filter(|v| v.is_finite()).ok_or("Expected vertical pixels")?;
                self.shared.wheels.lock().push([x, y, 0., dy]);
                self.shared.wake();
            }
            _ => return Err("Unknown interaction".into()),
        }
        state.pending = Some(Barrier::Input);
        Ok(value!({"frame":state.frame + 1}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capture_scales_and_clips_visible_pixels() {
        let image = || Image { w: 3, h: 2, scale: 2., pixels: vec![1, 2, 3, 4, 5, 6], cursor: CursorState::default() };
        let png = image().png(Some([0.5, 0.5, 2., 2.]), true).unwrap();
        assert_eq!(png, crate::png::encode(&[5, 6], 2, 1));
        assert!(image().png(Some([-2., 0., 1., 1.]), true).is_err());
    }
    #[test]
    fn render_ticks_alone_cannot_acknowledge_an_interaction() {
        let shared = Shared::default();
        let mut backend = crate::backend::Backend::cpu(2, 2);
        for barrier in [Barrier::Drag, Barrier::Input, Barrier::Commit, Barrier::Present(4)] {
            let waits = matches!(barrier, Barrier::Present(_));
            shared.control.state.lock().pending = Some(barrier);
            assert_eq!(shared.present_pending(), waits);
            shared.presented(3, 1., false, &mut backend);
            assert_eq!(shared.control.frame(), 0);
        }
        shared.presented(4, 1., false, &mut backend);
        assert_eq!(shared.control.frame(), 1);
    }

    #[test]
    fn a_drag_holds_the_barrier_until_t0_played_it_and_t1_drained_and_committed() {
        let shared = Shared::default();
        let mut backend = crate::backend::Backend::cpu(2, 2);
        shared.control.state.lock().pending = Some(Barrier::Drag);
        // T1 draining or committing cannot open a drag that T0 has not finished.
        let inspect = Inspect(None);
        inspect.commit_shown(1);
        assert!(matches!(shared.control.state.lock().pending, Some(Barrier::Drag)));
        shared.presented(9, 1., false, &mut backend);
        assert_eq!(shared.control.frame(), 0);
        shared.drag_done();
        assert!(matches!(shared.control.state.lock().pending, Some(Barrier::Input)));
        shared.control.state.lock().pending = Some(Barrier::Present(3));
        shared.presented(3, 1., false, &mut backend);
        assert_eq!(shared.control.frame(), 1);
    }
    #[test]
    fn the_digest_follows_pixels_and_the_painted_cursor() {
        let state = CursorState { x: 4., y: 4., source: cursor::Source::Virtual, ..Default::default() };
        let image = |cursor| Image { w: 2, h: 2, scale: 1., pixels: vec![1, 2, 3, 4], cursor };
        let a = image(state);
        assert_eq!(a.digest(true), image(state).digest(true));
        assert_ne!(a.digest(true), image(CursorState { x: 5., ..state }).digest(true), "the pointer moved");
        assert_eq!(a.digest(false), image(CursorState { x: 5., ..state }).digest(false), "--no-cursor ignores it");
        assert_ne!(a.digest(false), Image { pixels: vec![1, 2, 3, 5], ..image(state) }.digest(false));
    }
    #[test]
    fn screenshot_paints_the_cursor_unless_asked_not_to() {
        let state = CursorState { x: 4., y: 4., source: cursor::Source::Virtual, ..Default::default() };
        let image = || Image { w: 24, h: 24, scale: 1., pixels: vec![0xff80_8080; 24 * 24], cursor: state };
        let plain = image().png(None, false).unwrap();
        assert_eq!(plain, crate::png::encode(&vec![0xff80_8080; 24 * 24], 24, 24), "--no-cursor leaves the pixels untouched");
        assert_ne!(image().png(None, true).unwrap(), plain);
        let none = Image { cursor: CursorState::default(), ..image() };
        assert_eq!(none.png(None, true).unwrap(), plain, "no cursor, nothing painted");
    }
}
