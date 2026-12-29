//! Pure Win32 → Lapis mappings, unit-tested on every host.
//! Key ids are app.ts's platformKey: a Unicode scalar for printable keys,
//! 0x110000 + n for named keys (keys.rs, shared with Linux / Android). Modifier
//! bits: Shift 1, Control 2, Alt 4, Meta 8.

pub(crate) use crate::keys::*;

/// Virtual-key code → named key id, 0 for printable or unknown keys.
pub(crate) fn vk_named(vk: u32) -> u32 {
    match vk {
        0x08 => K_BACKSPACE,
        0x09 => K_TAB,
        0x0D => K_ENTER,
        0x10 | 0xA0 | 0xA1 => K_SHIFT,
        0x11 | 0xA2 | 0xA3 => K_CONTROL,
        0x12 | 0xA4 | 0xA5 => K_ALT,
        0x1B => K_ESCAPE,
        0x21 => K_PAGEUP,
        0x22 => K_PAGEDOWN,
        0x23 => K_END,
        0x24 => K_HOME,
        0x25 => K_LEFT,
        0x26 => K_UP,
        0x27 => K_RIGHT,
        0x28 => K_DOWN,
        0x2D => K_INSERT,
        0x2E => K_DELETE,
        0x5B | 0x5C => K_META,
        // F1–F24.
        0x5d => K_MENU,
        0x70..=0x87 => K_F1 + (vk - 0x70),
        _ => 0,
    }
}

/// A `ToUnicode` result (with an isolated keyboard state holding only Shift)
/// → printable key id. `n == -1` is a dead key: its spacing form still names
/// the key. Control characters and surrogate halves name nothing.
pub(crate) fn printable(n: i32, units: &[u16]) -> u32 {
    if !(n == 1 || n == -1) {
        return 0;
    }
    match units.first().copied() {
        Some(u) if u >= 0x20 && u != 0x7f && !(0xD800..0xE000).contains(&u) => u.into(),
        _ => 0,
    }
}

/// Lapis modifier bits from "is down" probes.
pub(crate) fn mods(shift: bool, control: bool, alt: bool, meta: bool) -> u32 {
    (shift as u32 * SHIFT) | (control as u32 * CONTROL) | (alt as u32 * ALT) | (meta as u32 * META)
}

/// Joins `WM_CHAR` UTF-16 units: a high surrogate waits for its pair.
#[derive(Default)]
pub(crate) struct Utf16Joiner {
    high: Option<u16>,
}
impl Utf16Joiner {
    /// The text to insert for one `WM_CHAR` unit, or `None` (pending half,
    /// control character, or an unpaired surrogate).
    pub(crate) fn push(&mut self, unit: u16) -> Option<Vec<u16>> {
        match unit {
            0xD800..=0xDBFF => {
                self.high = Some(unit);
                None
            }
            0xDC00..=0xDFFF => self.high.take().map(|h| vec![h, unit]),
            u if u < 0x20 || u == 0x7f => {
                self.high = None;
                None
            }
            u => {
                self.high = None;
                Some(vec![u])
            }
        }
    }
}

/// A `WM_UNICHAR` code point (UTF-32) → the UTF-16 text to insert; `UNICODE_NOCHAR`, controls and
/// non-scalars give nothing.
pub(crate) fn unichar(cp: u32) -> Option<Vec<u16>> {
    let c = char::from_u32(cp).filter(|c| !c.is_control() && cp != 0xFFFF)?;
    let mut b = [0u16; 2];
    Some(c.encode_utf16(&mut b).to_vec())
}

/// `WHEEL_DELTA` (120) per notch → points. One notch is three 16-point lines
/// (as on GTK and the X11 kernel); Windows' positive vertical delta scrolls up
/// (content moves down: dy < 0), positive horizontal scrolls right. A delta
/// that is not a whole notch comes from a precision touchpad or a free-spinning
/// wheel and is reported as precise.
pub(crate) fn wheel(delta: i16, horizontal: bool) -> (f64, f64, bool) {
    let pts = delta as f64 / 120. * 48.;
    let precise = delta % 120 != 0;
    if horizontal {
        (pts, 0., precise)
    } else {
        (0., -pts, precise)
    }
}

/// Device scale of a window DPI (96 = 1.0).
pub(crate) fn dpi_scale(dpi: u32) -> f64 {
    if dpi == 0 {
        1.
    } else {
        dpi as f64 / 96.
    }
}

/// Device pixels of `points` at `dpi`, rounded to nearest (MulDiv semantics).
pub(crate) fn device_px(points: i32, dpi: u32) -> i32 {
    ((points as i64 * dpi.max(1) as i64 + 48) / 96) as i32
}

/// `POINTER_BUTTON_CHANGE_TYPE` → (DOM button, down). Win32 first/second/third
/// are left/right/middle; DOM numbers them 0 left, 1 middle, 2 right, 3 back, 4 forward.
pub(crate) fn button_change(change: i32) -> Option<(u32, bool)> {
    let (button, down) = match change {
        1 | 2 => (0, change == 1),
        3 | 4 => (2, change == 3),
        5 | 6 => (1, change == 5),
        7 | 8 => (3, change == 7),
        9 | 10 => (4, change == 9),
        _ => return None,
    };
    Some((button, down))
}

/// CSS cursor kinds (macos.m `C_*`) → `IDC_*` resource ids; `None` hides the
/// cursor (C_NONE). Windows has no grab hand: grab / grabbing use the hand.
pub(crate) fn cursor_idc(kind: u32) -> Option<u16> {
    Some(match kind {
        2 | 8 | 9 => 32649,  // pointer, grab, grabbing: IDC_HAND
        3 => 32513,          // text: IDC_IBEAM
        4 | 18 => 32646,     // move, all-scroll: IDC_SIZEALL
        5 => 32514,          // wait: IDC_WAIT
        6 => 32651,          // help: IDC_HELP
        7 | 17 => 32648,     // not-allowed, no-drop: IDC_NO
        10 | 14 => 32515,    // crosshair, cell: IDC_CROSS
        11 => 32650,         // progress: IDC_APPSTARTING
        12 => return None,   // none
        19 => 32644,         // col-resize: IDC_SIZEWE
        20 => 32645,         // row-resize: IDC_SIZENS
        _ => 32512,          // auto, default, …: IDC_ARROW
    })
}

/// A caret rect `[x, y, w, h]` in points (client, top-left origin) → client
/// pixels `[left, top, right, bottom]` for the IME's candidate window; a
/// zero-width caret still gets one pixel.
pub(crate) fn caret_px(rect: [f64; 4], scale: f64) -> [i32; 4] {
    let [x, y, w, h] = rect.map(|v| if v.is_finite() { v * scale } else { 0. });
    let (l, t) = (x.floor() as i32, y.floor() as i32);
    [l, t, (x + w).ceil().max(l as f64 + 1.) as i32, (y + h).ceil() as i32]
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_virtual_keys_map_to_lapis_ids() {
        assert_eq!(vk_named(0x0D), K_ENTER);
        assert_eq!(vk_named(0x08), K_BACKSPACE);
        assert_eq!(vk_named(0x2D), K_INSERT);
        assert_eq!(vk_named(0x2E), K_DELETE);
        assert_eq!(vk_named(0x25), K_LEFT);
        assert_eq!(vk_named(0x28), K_DOWN);
        assert_eq!(vk_named(0x22), K_PAGEDOWN);
        assert_eq!(vk_named(0xA1), K_SHIFT);
        assert_eq!(vk_named(0xA3), K_CONTROL);
        assert_eq!(vk_named(0x12), K_ALT);
        assert_eq!(vk_named(0x5C), K_META);
        assert_eq!(vk_named(0x70), K_F1);
        assert_eq!(vk_named(0x5d), K_MENU);
        assert_eq!(vk_named(0x7B), K_F1 + 11);
        assert_eq!(vk_named(0x41), 0); // 'A' is printable
        assert_eq!(vk_named(0x20), 0); // space is printable
    }

    #[test]
    fn to_unicode_results_name_printable_keys() {
        assert_eq!(printable(1, &[b'a' as u16]), 'a' as u32);
        assert_eq!(printable(1, &[b' ' as u16]), ' ' as u32);
        assert_eq!(printable(-1, &[0x60]), 0x60); // dead grave
        assert_eq!(printable(1, &[0x1b]), 0); // control character
        assert_eq!(printable(0, &[b'a' as u16]), 0);
        assert_eq!(printable(2, &[0xD83D, 0xDE00]), 0); // a ligature or pair: no single key id
        assert_eq!(mods(true, false, true, false), SHIFT | ALT);
        assert_eq!(mods(false, true, false, true), CONTROL | META);
    }

    #[test]
    fn wm_char_units_join_surrogates_and_drop_controls() {
        let mut j = Utf16Joiner::default();
        assert_eq!(j.push('x' as u16), Some(vec!['x' as u16]));
        assert_eq!(j.push(0xD83D), None);
        assert_eq!(j.push(0xDE00), Some(vec![0xD83D, 0xDE00]));
        assert_eq!(j.push(0xDE00), None); // unpaired low half
        assert_eq!(j.push(0x08), None); // backspace arrives as a key, not text
        assert_eq!(j.push(0xD83D), None);
        assert_eq!(j.push(0x0d), None); // a control resets a pending half
        assert_eq!(j.push(0xDE00), None);
        assert_eq!(j.push(0x4E2D), Some(vec![0x4E2D]));
        assert_eq!(unichar(0x1F600), Some(vec![0xD83D, 0xDE00]));
        assert_eq!(unichar('中' as u32), Some(vec![0x4E2D]));
        assert_eq!(unichar(0xFFFF), None, "UNICODE_NOCHAR");
        assert_eq!(unichar(0xD800), None);
        assert_eq!(unichar(0x0d), None);
    }

    #[test]
    fn wheel_notches_and_precise_deltas() {
        assert_eq!(wheel(120, false), (0., -48., false));
        assert_eq!(wheel(-240, false), (0., 96., false));
        assert_eq!(wheel(120, true), (48., 0., false));
        assert_eq!(wheel(30, false), (0., -12., true));
    }

    #[test]
    fn dpi_math_and_buttons_and_cursors() {
        assert_eq!(dpi_scale(96), 1.);
        assert_eq!(dpi_scale(144), 1.5);
        assert_eq!(dpi_scale(0), 1.);
        assert_eq!(device_px(800, 96), 800);
        assert_eq!(device_px(800, 120), 1000);
        assert_eq!(device_px(101, 144), 152); // 151.5 rounds up
        assert_eq!(device_px(3, 168), 5); // 5.25
        assert_eq!(button_change(1), Some((0, true)));
        assert_eq!(button_change(4), Some((2, false)));
        assert_eq!(button_change(5), Some((1, true)));
        assert_eq!(button_change(10), Some((4, false)));
        assert_eq!(button_change(0), None);
        assert_eq!(cursor_idc(0), Some(32512));
        assert_eq!(cursor_idc(3), Some(32513));
        assert_eq!(cursor_idc(12), None);
        assert_eq!(cursor_idc(19), Some(32644));
        assert_eq!(caret_px([10., 20., 0., 16.], 1.5), [15, 30, 16, 54]);
        assert_eq!(caret_px([10.2, 20., 2., 16.], 1.), [10, 20, 13, 36]);
        assert_eq!(caret_px([f64::NAN, 0., 0., 0.], 2.), [0, 0, 1, 0]);
    }
}
