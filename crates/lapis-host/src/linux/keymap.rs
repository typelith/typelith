//! Key ids shared with app.ts's platformKey: a Unicode scalar for printable
//! keys, 0x110000 + n for named keys (macos.m `K_*`). Modifier bits: Shift 1,
//! Control 2, Alt 4, Meta 8. xkb.rs decodes the evdev codes of Wayland and the
//! keycodes of X11 with the user's keymap; [`evdev_key`]'s US table is the
//! fallback without libxkbcommon. Text input (IME) goes through ime.rs / text_input.rs.

pub(crate) use crate::keys::*;

/// Linux input-event-codes.h → key id (US layout for printable keys; the
/// fallback when libxkbcommon is missing).
pub(crate) fn evdev_key(code: u32, shift: bool) -> u32 {
    const ROWS: [(u32, &str, &str); 8] = [
        (2, "1234567890-=", "!@#$%^&*()_+"),
        (16, "qwertyuiop[]", "QWERTYUIOP{}"),
        (30, "asdfghjkl;'`", "ASDFGHJKL:\"~"),
        (43, "\\zxcvbnm,./", "|ZXCVBNM<>?"),
        (57, " ", " "),
        (55, "*", "*"),
        (71, "789-456+1230.", "789-456+1230."),
        (98, "/", "/"),
    ];
    let named = match code {
        127 | 139 => K_MENU,
        1 => K_ESCAPE,
        14 => K_BACKSPACE,
        15 => K_TAB,
        28 | 96 => K_ENTER,
        29 | 97 => K_CONTROL,
        42 | 54 => K_SHIFT,
        56 | 100 => K_ALT,
        125 | 126 => K_META,
        59..=68 => K_F1 + (code - 59),
        87 => K_F1 + 10,
        88 => K_F1 + 11,
        102 => K_HOME,
        103 => K_UP,
        104 => K_PAGEUP,
        105 => K_LEFT,
        106 => K_RIGHT,
        107 => K_END,
        108 => K_DOWN,
        109 => K_PAGEDOWN,
        110 => K_INSERT,
        111 => K_DELETE,
        183..=194 => K_F1 + 12 + (code - 183),
        _ => 0,
    };
    if named != 0 {
        return named;
    }
    for (start, plain, shifted) in ROWS {
        let row = if shift { shifted } else { plain };
        if let Some(c) = code.checked_sub(start).and_then(|i| row.chars().nth(i as usize)) {
            return c as u32;
        }
    }
    0
}

/// X11 keysym → key id. Latin-1 keysyms equal their code point; Unicode
/// keysyms are 0x0100_0000 + code point (X11 keysymdef.h). ISO_Level3_Shift
/// (AltGr) is no key id: it picks a character and is no Alt shortcut.
pub(crate) fn keysym_key(sym: u32) -> u32 {
    match sym {
        0xff63 | 0xff9e => K_INSERT,
        0xff67 => K_MENU,
        0xff0d | 0xff8d => K_ENTER,
        0xff09 | 0xfe20 | 0xff89 => K_TAB,
        0xff08 => K_BACKSPACE,
        0xffff | 0xff9f => K_DELETE,
        0xff1b => K_ESCAPE,
        0xff51 | 0xff96 => K_LEFT,
        0xff52 | 0xff97 => K_UP,
        0xff53 | 0xff98 => K_RIGHT,
        0xff54 | 0xff99 => K_DOWN,
        0xff50 | 0xff95 => K_HOME,
        0xff57 | 0xff9c => K_END,
        0xff55 | 0xff9a => K_PAGEUP,
        0xff56 | 0xff9b => K_PAGEDOWN,
        0xffe1 | 0xffe2 => K_SHIFT,
        0xffe3 | 0xffe4 => K_CONTROL,
        0xffe9 | 0xffea => K_ALT,
        0xffe7 | 0xffe8 | 0xffeb | 0xffec => K_META,
        0xffbe..=0xffd5 => K_F1 + (sym - 0xffbe),
        0x20..=0x7e | 0xa0..=0xff => sym,
        0x0100_0020..=0x0110_ffff => {
            let c = sym - 0x0100_0000;
            if char::from_u32(c).is_some() && c != 0x7f {
                c
            } else {
                0
            }
        }
        _ => 0,
    }
}

/// The pressed modifier keys, tracked from key events so the bits never
/// depend on a keymap's modifier index order. By key code: a release takes back what its press gave, whatever the key reads
/// by then (the Alt key reads Meta_L while Shift is down).
#[derive(Default)]
pub(crate) struct Modifiers {
    held: Vec<(u32, u32)>,
}
impl Modifiers {
    /// Returns the bit that the event is about: of the key that went down, or of the press that this release ends.
    pub(crate) fn update(&mut self, code: u32, key: u32, down: bool) -> u32 {
        let at = self.held.iter().position(|h| h.0 == code);
        let was = at.map_or(0, |i| self.held.swap_remove(i).1);
        if !down {
            return was;
        }
        let bit = modifier_bit(key);
        if bit != 0 {
            self.held.push((code, bit));
        }
        bit
    }
    pub(crate) fn bits(&self) -> u32 {
        self.held.iter().fold(0, |m, h| m | h.1)
    }
    pub(crate) fn clear(&mut self) {
        self.held.clear();
    }
}

/// X11 core modifier mask → Lapis bits (Shift, Control, Mod1 = Alt, Mod4 = Super).
pub(crate) fn x11_mods(state: u16) -> u32 {
    let mut m = 0;
    if state & 1 != 0 {
        m |= SHIFT;
    }
    if state & 4 != 0 {
        m |= CONTROL;
    }
    if state & 8 != 0 {
        m |= ALT;
    }
    if state & 0x40 != 0 {
        m |= META;
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_modifier_is_released_as_it_was_pressed() {
        // Alt down, Shift down, then the Alt key up, which now reads Meta; and Shift first, then Alt, Shift up, Alt up
        for order in [[(64, K_ALT, true), (50, K_SHIFT, true), (64, K_META, false), (50, K_SHIFT, false)], [(50, K_SHIFT, true), (64, K_META, true), (50, K_SHIFT, false), (64, K_ALT, false)]] {
            let mut m = Modifiers::default();
            for (code, key, down) in order {
                m.update(code, key, down);
            }
            assert_eq!(m.bits(), 0, "{order:?}");
        }
    }

    #[test]
    fn evdev_printable_and_named_keys() {
        assert_eq!(evdev_key(30, false), 'a' as u32);
        assert_eq!(evdev_key(30, true), 'A' as u32);
        assert_eq!(evdev_key(2, true), '!' as u32);
        assert_eq!(evdev_key(43, false), '\\' as u32);
        assert_eq!(evdev_key(53, true), '?' as u32);
        assert_eq!(evdev_key(57, false), ' ' as u32);
        assert_eq!(evdev_key(28, false), K_ENTER);
        assert_eq!(evdev_key(96, false), K_ENTER);
        assert_eq!(evdev_key(105, false), K_LEFT);
        assert_eq!(evdev_key(88, false), K_F1 + 11);
        assert_eq!(evdev_key(183, false), K_F1 + 12);
        assert_eq!(evdev_key(194, false), K_F1 + 23);
        assert_eq!(evdev_key(110, false), K_INSERT);
        assert_eq!(evdev_key(127, false), K_MENU);
        assert_eq!(keysym_key(0xff63), K_INSERT);
        assert_eq!(keysym_key(0xff67), K_MENU);
        assert_eq!(keysym_key(0xffd5), K_F1 + 23);
        assert_eq!(evdev_key(54, false), K_SHIFT);
        assert_eq!(evdev_key(240, false), 0);
    }

    #[test]
    fn keysyms_cover_latin1_unicode_and_named() {
        assert_eq!(keysym_key(0x61), 'a' as u32);
        assert_eq!(keysym_key(0xe9), 'é' as u32);
        assert_eq!(keysym_key(0x0100_4e2d), '中' as u32);
        assert_eq!(keysym_key(0xff0d), K_ENTER);
        assert_eq!(keysym_key(0xffc9), K_F1 + 11);
        assert_eq!(keysym_key(0xffeb), K_META);
        assert_eq!(keysym_key(0x0100_d800), 0); // a surrogate is no scalar
        assert_eq!(keysym_key(0xfd01), 0);
        assert_eq!(keysym_key(0xff96), K_LEFT); // KP_Left: the keypad without NumLock
        assert_eq!(keysym_key(0xff9f), K_DELETE);
        assert_eq!(keysym_key(0xfe03), 0); // AltGr would block its own characters as an Alt shortcut
    }

    #[test]
    fn modifiers_survive_both_sides_and_map_x11_masks() {
        let mut m = Modifiers::default();
        m.update(50, K_SHIFT, true);
        m.update(62, K_SHIFT, true); // left and right
        m.update(50, K_SHIFT, false);
        m.update(37, K_CONTROL, true);
        assert_eq!(m.bits(), SHIFT | CONTROL);
        m.update(62, K_SHIFT, false);
        assert_eq!(m.bits(), CONTROL);
        m.clear();
        assert_eq!(m.bits(), 0);
        assert_eq!(x11_mods(1 | 4 | 8 | 0x40 | 2 | 0x10), SHIFT | CONTROL | ALT | META);
        assert_eq!(x11_mods(2 | 0x10), 0); // CapsLock (Lock) and NumLock (Mod2) ignored
    }
}
