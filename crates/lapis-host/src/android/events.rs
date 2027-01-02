//! Pure translation of what the firmware forwards (MotionEvent, KeyEvent,
//! WindowInsets) into the kernel's shared shapes. No JNI, no NDK: unit-tested
//! on the host.
use crate::input::{LithPointerSample, MouseButtons, Touches, DEVICE_DIRECT, DEVICE_STYLUS};
use crate::keys::*;

/// The Activity's lifecycle, as the firmware reports it (`LapisNative.RESUMED` …; 2: stopped).
pub(crate) const RESUMED: u32 = 0;
const PAUSED: u32 = 1;
pub(crate) const DESTROYED: u32 = 3;
/// A paused Activity can still be seen: a dialog of another one is over it, or the user works in the other half of the
/// screen. A stopped one cannot.
pub(crate) fn shows(lifecycle: u32) -> bool {
    lifecycle <= PAUSED
}

// android.view.MotionEvent
const ACTION_DOWN: i32 = 0;
const ACTION_UP: i32 = 1;
const ACTION_MOVE: i32 = 2;
const ACTION_CANCEL: i32 = 3;
const ACTION_POINTER_DOWN: i32 = 5;
const ACTION_POINTER_UP: i32 = 6;
const ACTION_HOVER_MOVE: i32 = 7;
const ACTION_HOVER_EXIT: i32 = 10;
const ACTION_BUTTON_PRESS: i32 = 11;
const ACTION_BUTTON_RELEASE: i32 = 12;
const TOOL_TYPE_STYLUS: i32 = 2;
const TOOL_TYPE_MOUSE: i32 = 3;
const TOOL_TYPE_ERASER: i32 = 4;

/// Floats per pointer in `nativeMotion`'s array: id, x, y, pressure, touchMajor (pixels).
pub(crate) const MOTION_STRIDE: usize = 5;

/// One MotionEvent sample as the firmware packs it (historical samples come
/// first as `ACTION_MOVE` calls with their own times).
pub(crate) struct Motion<'a> {
    pub time_ns: i64,
    /// `getActionMasked()`
    pub action: i32,
    /// `getActionIndex()`: the pointer a DOWN / UP is about.
    pub action_index: i32,
    pub tool: i32,
    /// `getButtonState()`
    pub buttons: i32,
    pub meta: i32,
    pub data: &'a [f32],
}

#[derive(Debug)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))] // read by host.rs
pub(crate) enum Out {
    Pointer(LithPointerSample),
    /// The id-0 pointer of a mouse (Linux / macOS convention): `id` is the
    /// DOM button for DOWN / UP, 0 for MOVE.
    Mouse { kind: u32, id: u64, mods: u32, x: f64, y: f64 },
    Key { kind: u32, key: u32, mods: u32, code: u32 },
}

#[cfg(test)]
impl PartialEq for Out {
    fn eq(&self, other: &Self) -> bool {
        format!("{self:?}") == format!("{other:?}")
    }
}

/// KeyEvent / MotionEvent metaState → Lapis modifier bits.
pub(crate) fn mods(meta: i32) -> u32 {
    let mut m = 0;
    if meta & 0x1 != 0 {
        m |= SHIFT; // META_SHIFT_ON
    }
    if meta & 0x1000 != 0 {
        m |= CONTROL; // META_CTRL_ON
    }
    if meta & 0x2 != 0 {
        m |= ALT; // META_ALT_ON
    }
    if meta & 0x10000 != 0 {
        m |= META; // META_META_ON
    }
    m
}

/// android.view.KeyEvent keyCode → key id; `unicode` is
/// `getUnicodeChar(metaState)` for printable keys (0 otherwise).
pub(crate) fn key(code: i32, unicode: i32) -> u32 {
    let named = match code {
        66 | 160 => K_ENTER,       // ENTER, NUMPAD_ENTER
        61 => K_TAB,               // TAB
        67 => K_BACKSPACE,         // DEL
        112 => K_DELETE,           // FORWARD_DEL
        111 => K_ESCAPE,           // ESCAPE
        21 => K_LEFT,              // DPAD_LEFT
        22 => K_RIGHT,             // DPAD_RIGHT
        23 => K_ENTER,             // DPAD_CENTER
        124 => K_INSERT,
        20 => K_DOWN,              // DPAD_DOWN
        19 => K_UP,                // DPAD_UP
        122 => K_HOME,             // MOVE_HOME
        123 => K_END,              // MOVE_END
        92 => K_PAGEUP,            // PAGE_UP
        93 => K_PAGEDOWN,          // PAGE_DOWN
        59 | 60 => K_SHIFT,        // SHIFT_LEFT / RIGHT
        113 | 114 => K_CONTROL,    // CTRL_LEFT / RIGHT
        57 | 58 => K_ALT,          // ALT_LEFT / RIGHT
        117 | 118 => K_META,       // META_LEFT / RIGHT
        82 => K_MENU,
        131..=142 => K_F1 + (code - 131) as u32, // F1..F12
        _ => 0,
    };
    if named != 0 {
        return named;
    }
    match u32::try_from(unicode).ok().and_then(char::from_u32) {
        Some(c) if !c.is_control() => c as u32,
        _ => 0,
    }
}

/// The US letter at the place of a hardware key (`KEYCODE_A`..`KEYCODE_Z`), else 0.
pub(crate) fn physical(code: i32) -> u32 {
    u32::try_from(code - 29).ok().filter(|n| *n < 26).map_or(0, |n| u32::from(b'a') + n)
}

/// `KeyEvent.ACTION_DOWN` (0) / `ACTION_UP` (1) → IN_KEYDOWN / IN_KEYUP.
pub(crate) fn key_event(action: i32, code: i32, unicode: i32, meta: i32) -> Option<Out> {
    let kind = match action {
        0 => IN_KEYDOWN,
        1 => IN_KEYUP,
        _ => return None,
    };
    let key = key(code, unicode);
    (key != 0).then_some(Out::Key { kind, key, mods: mods(meta), code: code as u32 })
}

/// The DOM button of a MotionEvent button-state change (primary 1,
/// secondary 2, tertiary 4, back 8, forward 16).
fn dom_button(changed: i32) -> Option<u64> {
    [1, 4, 2, 8, 16].iter().position(|b| changed & b != 0).map(|i| i as u64)
}

/// The touch and mouse state of the surface.
#[derive(Default)]
pub(crate) struct Contacts {
    touches: Touches,
    mouse_buttons: i32,
    mouse: MouseButtons,
}

impl Contacts {
    /// Drops every live contact (surface lost, window closed): each gets a Cancel.
    pub(crate) fn cancel_all(&mut self, time_ns: u64, out: &mut Vec<Out>) {
        out.extend(self.touches.cancel_all(time_ns).into_iter().map(Out::Pointer));
        self.cancel_mouse(0, out);
    }

    fn cancel_mouse(&mut self, mods: u32, out: &mut Vec<Out>) {
        self.mouse_buttons = 0;
        out.extend(self.mouse.cancel().into_iter().map(|(kind, id, x, y)| Out::Mouse { kind, id, mods, x, y }));
    }

    /// `density` converts the firmware's pixels to points.
    pub(crate) fn motion(&mut self, m: &Motion<'_>, density: f32, out: &mut Vec<Out>) {
        let count = m.data.len() / MOTION_STRIDE;
        let density = if density.is_finite() && density > 0. { density } else { 1. };
        let at = |n: usize| {
            let p = &m.data[n * MOTION_STRIDE..(n + 1) * MOTION_STRIDE];
            (p[0] as i32, p[1] / density, p[2] / density, p[3], p[4] / density)
        };
        let mods = mods(m.meta);
        let time_ns = m.time_ns.max(0) as u64;
        if m.tool == TOOL_TYPE_MOUSE {
            if count == 0 {
                return;
            }
            let (_, x, y, _, _) = at(0);
            let (x, y) = (x as f64, y as f64);
            self.mouse.moved(x, y);
            let buttons = if m.action == ACTION_DOWN && m.buttons == 0 { 1 } else { m.buttons };
            match m.action {
                ACTION_HOVER_EXIT => out.push(Out::Mouse { kind: IN_MOVE, id: 0, mods, x: -1., y: -1. }),
                ACTION_CANCEL => self.cancel_mouse(mods, out),
                ACTION_UP => {
                    if let Some(id) = dom_button(self.mouse_buttons) {
                        self.mouse.change(id as u32, false);
                        out.push(Out::Mouse { kind: IN_UP, id, mods, x, y });
                    }
                    self.mouse_buttons = 0;
                }
                ACTION_DOWN | ACTION_BUTTON_PRESS | ACTION_BUTTON_RELEASE | ACTION_MOVE | ACTION_HOVER_MOVE => {
                    let pressed = buttons & !self.mouse_buttons;
                    let released = self.mouse_buttons & !buttons;
                    if let Some(id) = dom_button(released) {
                        self.mouse.change(id as u32, false);
                        out.push(Out::Mouse { kind: IN_UP, id, mods, x, y });
                    }
                    if let Some(id) = dom_button(pressed) {
                        self.mouse.change(id as u32, true);
                        out.push(Out::Mouse { kind: IN_DOWN, id, mods, x, y });
                    }
                    if pressed == 0 && released == 0 {
                        out.push(Out::Mouse { kind: IN_MOVE, id: 0, mods, x, y });
                    }
                    self.mouse_buttons = buttons;
                }
                _ => {}
            }
            return;
        }
        let device = if matches!(m.tool, TOOL_TYPE_STYLUS | TOOL_TYPE_ERASER) { DEVICE_STYLUS } else { DEVICE_DIRECT };
        let mut sample = |this: &mut Self, n: usize, kind: u32| {
            let (id, x, y, pressure, major) = at(n);
            if kind == IN_MOVE && this.touches.last(id).is_some_and(|p| time_ns <= p.timestamp_ns && p.phase != 0) {
                return; // a stale historical sample
            }
            out.extend(this.touches.sample(id, kind, device, |p| {
                p.timestamp_ns = p.timestamp_ns.max(time_ns);
                p.x_pt = x;
                p.y_pt = y;
                p.pressure = pressure.clamp(0., 1.);
                p.radius_pt = major / 2.;
                p.modifiers = mods;
            }).map(Out::Pointer));
        };
        let index = usize::try_from(m.action_index).unwrap_or(usize::MAX);
        match m.action {
            ACTION_DOWN | ACTION_POINTER_DOWN if index < count => sample(self, index, IN_DOWN),
            ACTION_UP | ACTION_POINTER_UP if index < count => sample(self, index, IN_UP),
            ACTION_MOVE => (0..count).for_each(|n| sample(self, n, IN_MOVE)),
            ACTION_CANCEL => (0..count).for_each(|n| sample(self, n, IN_CANCEL)),
            _ => {}
        }
    }
}

/// `nativeMetrics`' float array, in this order (pixels unless noted).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Config {
    pub width_px: f32,
    pub height_px: f32,
    /// `DisplayMetrics.density` (pixels per dp)
    pub density: f32,
    pub refresh_hz: f32,
    /// systemBars | displayCutout insets: top, right, bottom, left
    pub safe_px: [f32; 4],
    /// `WindowInsets.Type.ime()` bottom
    pub ime_px: f32,
    pub font_scale: f32,
    pub dark: bool,
    pub high_contrast: bool,
    pub reduce_motion: bool,
    mouse: bool,
}
pub(crate) const CONFIG_LEN: usize = 14;
impl Default for Config {
    fn default() -> Self {
        Self {
            width_px: 0.,
            height_px: 0.,
            density: 1.,
            refresh_hz: 60.,
            safe_px: [0.; 4],
            ime_px: 0.,
            font_scale: 1.,
            dark: false,
            high_contrast: false,
            reduce_motion: false,
            mouse: false,
        }
    }
}
impl Config {
    /// Unknown or malformed fields keep the previous value.
    pub(crate) fn merge(&mut self, a: &[f32]) {
        if a.len() < CONFIG_LEN {
            return;
        }
        let pos = |v: f32, old: f32| if v.is_finite() && v > 0. { v } else { old };
        let nonneg = |v: f32| if v.is_finite() && v > 0. { v } else { 0. };
        self.width_px = pos(a[0], self.width_px);
        self.height_px = pos(a[1], self.height_px);
        self.density = pos(a[2], self.density);
        self.refresh_hz = pos(a[3], self.refresh_hz);
        self.safe_px = [nonneg(a[4]), nonneg(a[5]), nonneg(a[6]), nonneg(a[7])];
        self.ime_px = nonneg(a[8]);
        self.font_scale = pos(a[9], self.font_scale);
        self.dark = a[10] != 0.;
        self.high_contrast = a[11] != 0.;
        self.reduce_motion = a[12] != 0.;
        // Older Activities end at a[13] (rotation).
        self.mouse = a.get(14) == Some(&1.);
    }

    /// The surface in points.
    pub(crate) fn points(&self) -> (f32, f32) {
        (self.width_px / self.density, self.height_px / self.density)
    }

    pub(crate) fn view(&self, foreground: bool) -> crate::metrics::View {
        let (w, h) = self.points();
        crate::metrics::View {
            width: w,
            height: h,
            scale: self.density,
            fps: self.refresh_hz,
            safe: self.safe_px.map(|v| v / self.density),
            text_scale: self.font_scale,
            dark: self.dark,
            high_contrast: self.high_contrast,
            reduce_motion: self.reduce_motion,
            primary_pointer: u8::from(!self.mouse),
            can_hover: self.mouse,
            foreground,
            window_state: 0,
            keyboard_guide: self.ime_rect(self.ime_px),
            sample_guide: true,
            ..Default::default()
        }
    }

    /// The IME's occlusion rect [x, y, w, h] in points for a bottom inset.
    pub(crate) fn ime_rect(&self, ime_px: f32) -> [f32; 4] {
        let (w, h) = self.points();
        let k = (ime_px / self.density).clamp(0., h);
        if k <= 0. {
            [0.; 4]
        } else {
            [0., h - k, w, k]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const PRIMARY: u8 = 1;

    #[test]
    fn a_paused_activity_still_shows() {
        assert_eq!([RESUMED, 1, 2, DESTROYED].map(shows), [true, true, false, false]);
    }

    fn pointers(out: &[Out]) -> Vec<(u16, u32, u32, f32, f32, u8)> {
        out.iter()
            .filter_map(|o| match o {
                Out::Pointer(p) => Some((p.phase, p.pointer_id, p.press_seq, p.x_pt, p.y_pt, p.flags)),
                _ => None,
            })
            .collect()
    }

    fn motion(c: &mut Contacts, t: i64, action: i32, index: i32, data: &[f32]) -> Vec<Out> {
        let mut out = Vec::new();
        let m = Motion { time_ns: t, action, action_index: index, tool: 1, buttons: 0, meta: 0, data };
        c.motion(&m, 2., &mut out);
        out
    }

    #[test]
    fn multitouch_maps_android_ids_to_generation_slots() {
        let mut c = Contacts::default();
        let a = motion(&mut c, 10, ACTION_DOWN, 0, &[7., 20., 40., 0.5, 8.]);
        assert_eq!(pointers(&a), [(17, 1 << 4, 1, 10., 20., PRIMARY)]);
        let b = motion(&mut c, 20, ACTION_POINTER_DOWN, 1, &[7., 20., 40., 0.5, 8., 3., 60., 80., 1., 8.]);
        assert_eq!(pointers(&b), [(17, (1 << 4) | 1, 2, 30., 40., 0)]);
        let m = motion(&mut c, 30, ACTION_MOVE, 0, &[7., 22., 42., 0.5, 8., 3., 62., 82., 1., 8.]);
        assert_eq!(pointers(&m).iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(), [(16, 16), (16, 17)]);
        // A stale historical sample (time not after the last) is dropped.
        assert!(motion(&mut c, 30, ACTION_MOVE, 0, &[7., 0., 0., 0.5, 8.]).is_empty());
        let up = motion(&mut c, 40, ACTION_POINTER_UP, 0, &[7., 22., 42., 0.5, 8., 3., 62., 82., 1., 8.]);
        assert_eq!(pointers(&up), [(18, 16, 1, 11., 21., PRIMARY)]);
        // Slot 0 is reused with the next generation.
        let again = motion(&mut c, 50, ACTION_POINTER_DOWN, 0, &[9., 2., 2., 1., 8., 3., 62., 82., 1., 8.]);
        assert_eq!(pointers(&again), [(17, 2 << 4, 3, 1., 1., 0)]);
        let cancel = motion(&mut c, 60, ACTION_CANCEL, 0, &[9., 2., 2., 1., 8., 3., 62., 82., 1., 8.]);
        assert_eq!(pointers(&cancel).iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(), [(23, 32), (23, 17)]);
        let mut out = Vec::new();
        c.cancel_all(70, &mut out);
        assert!(out.is_empty(), "cancel cleared every slot");
    }

    #[test]
    fn a_cancelled_mouse_press_is_not_a_click() {
        let mouse = |action, buttons, c: &mut Contacts| {
            let mut out = Vec::new();
            let data = [0., 10., 20., 0., 0.];
            c.motion(&Motion { time_ns: 1, action, action_index: 0, tool: TOOL_TYPE_MOUSE, buttons, meta: 0, data: &data }, 2., &mut out);
            out
        };
        let cancel = [Out::Mouse { kind: IN_CANCEL, id: 0, mods: 0, x: 5., y: 10. }];
        let mut c = Contacts::default();
        mouse(ACTION_DOWN, 1, &mut c);
        assert_eq!(mouse(ACTION_CANCEL, 0, &mut c), cancel);
        // The surface goes while the button is down.
        mouse(ACTION_DOWN, 1, &mut c);
        let mut out = Vec::new();
        c.cancel_all(9, &mut out);
        assert_eq!(out, cancel);
        assert!(mouse(ACTION_UP, 0, &mut c).is_empty());
    }

    #[test]
    fn mouse_buttons_follow_the_linux_id0_convention() {
        let mut c = Contacts::default();
        let mut out = Vec::new();
        let mut m = |action, buttons| {
            let data = [0., 10., 20., 0., 0.];
            c.motion(&Motion { time_ns: 1, action, action_index: 0, tool: TOOL_TYPE_MOUSE, buttons, meta: 0x1001, data: &data }, 2., &mut out);
        };
        m(ACTION_HOVER_MOVE, 0);
        m(ACTION_DOWN, 1);
        m(ACTION_BUTTON_PRESS, 1 | 2);
        m(ACTION_BUTTON_RELEASE, 1);
        m(ACTION_UP, 0);
        let mods = SHIFT | CONTROL;
        let mouse = |kind, id| Out::Mouse { kind, id, mods, x: 5., y: 10. };
        assert_eq!(out, [mouse(IN_MOVE, 0), mouse(IN_DOWN, 0), mouse(IN_DOWN, 2), mouse(IN_UP, 2), mouse(IN_UP, 0)]);
    }

    #[test]
    fn keycodes_and_meta_state() {
        assert_eq!(key(66, 10), K_ENTER);
        assert_eq!(key(82, 0), K_MENU);
        assert_eq!(key(67, 0), K_BACKSPACE);
        assert_eq!(key(142, 0), K_F1 + 11);
        assert_eq!(key(29, 'a' as i32), 'a' as u32);
        assert_eq!(key(29, 'A' as i32), 'A' as u32);
        assert_eq!(key(0, 0), 0);
        assert_eq!(key(0, 0x1b), 0, "control characters are not printable keys");
        assert_eq!(mods(0x1 | 0x2 | 0x1000 | 0x10000), SHIFT | ALT | CONTROL | META);
        // Shortcuts of a layout without Latin letters take the letter at the key's place (KEYCODE_A..Z).
        let base = |c: char, code| crate::keys::command_base(c as u32, physical(code));
        assert_eq!([base('ф', 29), base('я', 54), base('a', 45), base('б', 55)], ['a' as u32, 'z' as u32, 'a' as u32, 'б' as u32]);
        assert_eq!([key(23, 0), key(124, 0)], [K_ENTER, K_INSERT]);
        assert_eq!(key_event(0, 62, ' ' as i32, 0), Some(Out::Key { kind: IN_KEYDOWN, key: ' ' as u32, mods: 0, code: 62 }));
        assert_eq!(key_event(2, 62, ' ' as i32, 0), None, "ACTION_MULTIPLE is not forwarded");
    }

    #[test]
    fn mouse_hotplug_preserves_legacy_touch_default() {
        let mut c = Config::default();
        for mouse in [false, true, false] {
            let mut values = [0.; 15];
            values[14] = u8::from(mouse).into();
            c.merge(&values);
            let v = c.view(true);
            assert_eq!((v.primary_pointer, v.can_hover), (u8::from(!mouse), mouse));
        }
    }

    #[test]
    fn insets_become_points() {
        let mut c = Config::default();
        c.merge(&[1080., 2400., 2.5, 120., 100., 0., 50., 0., 750., 1.3, 1., 0., 1., 0.]);
        let v = c.view(true);
        assert_eq!((v.width, v.height, v.scale, v.fps), (432., 960., 2.5, 120.));
        assert_eq!(v.safe, [40., 0., 20., 0.]);
        assert!(v.sample_guide);
        assert_eq!(v.keyboard_guide, [0., 660., 432., 300.]);
        assert!(v.dark && v.reduce_motion && !v.high_contrast && v.foreground);
        assert_eq!(v.text_scale, 1.3);
        assert_eq!(c.ime_rect(750.), [0., 660., 432., 300.]);
        assert_eq!(c.ime_rect(0.), [0.; 4]);
        // Malformed fields keep the previous value; short arrays are ignored.
        c.merge(&[f32::NAN, -1., 0., 0., -5., 0., 0., 0., 0., 0., 0., 0., 0., 0.]);
        assert_eq!((c.width_px, c.height_px, c.density, c.refresh_hz, c.safe_px[0]), (1080., 2400., 2.5, 120., 0.));
        assert_eq!(c.view(true).keyboard_guide, [0.; 4]);
        c.merge(&[1.; 3]);
        assert_eq!(c.width_px, 1080.);
    }
}
