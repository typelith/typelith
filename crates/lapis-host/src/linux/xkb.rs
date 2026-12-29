//! The user's XKB keymap on Wayland and X11 (system libraries are
//! dlopen'ed on demand). libxkbcommon turns a key plus the state of
//! `wl_keyboard.modifiers` or of the X event into keysyms and text in the user's
//! layout; without it [`decode`] keeps the US table of `keymap::evdev_key`.
use super::ime::Key;
use super::keymap;
use super::xcb::XcbConnection;
use libloading::Library;
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::OnceLock;

type Ptr = *mut c_void;

#[repr(C)]
struct RuleNames {
    rules: *const c_char,
    model: *const c_char,
    layout: *const c_char,
    variant: *const c_char,
    options: *const c_char,
}

/// libxkbcommon's stable C ABI (xkbcommon.h), copied out of the library.
struct ComposeApi {
    table: unsafe extern "C" fn(Ptr, *const c_char, c_int) -> Ptr,
    table_unref: unsafe extern "C" fn(Ptr),
    new: unsafe extern "C" fn(Ptr, c_int) -> Ptr,
    unref: unsafe extern "C" fn(Ptr),
    feed: unsafe extern "C" fn(Ptr, u32) -> c_int,
    status: unsafe extern "C" fn(Ptr) -> c_int,
    utf8: unsafe extern "C" fn(Ptr, *mut c_char, usize) -> c_int,
    reset: unsafe extern "C" fn(Ptr),
}

struct Api {
    compose: Option<ComposeApi>,
    context_new: unsafe extern "C" fn(c_int) -> Ptr,
    context_unref: unsafe extern "C" fn(Ptr),
    keymap_from_string: unsafe extern "C" fn(Ptr, *const c_char, c_int, c_int) -> Ptr,
    keymap_from_names: unsafe extern "C" fn(Ptr, *const RuleNames, c_int) -> Ptr,
    keymap_unref: unsafe extern "C" fn(Ptr),
    key_repeats: unsafe extern "C" fn(Ptr, u32) -> c_int,
    syms_by_level: unsafe extern "C" fn(Ptr, u32, u32, u32, *mut *const u32) -> c_int,
    state_new: unsafe extern "C" fn(Ptr) -> Ptr,
    state_unref: unsafe extern "C" fn(Ptr),
    update_mask: unsafe extern "C" fn(Ptr, u32, u32, u32, u32, u32, u32) -> c_int,
    one_sym: unsafe extern "C" fn(Ptr, u32) -> u32,
    utf32: unsafe extern "C" fn(Ptr, u32) -> u32,
    key_layout: unsafe extern "C" fn(Ptr, u32) -> u32,
    sym_to_utf32: unsafe extern "C" fn(u32) -> u32,
    _lib: Library,
}

fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(|| {
        // SAFETY: loading libxkbcommon runs no initializer with preconditions; each
        // symbol is copied out with its xkbcommon.h signature and the library stays
        // loaded for the process (the static owns it).
        unsafe {
            let lib = Library::new("libxkbcommon.so.0").ok()?;
            macro_rules! sym {
                ($name:literal) => {
                    *lib.get($name).ok()?
                };
            }
            // Older libxkbcommon installations can still decode ordinary keys.
            let compose = (|| Some(ComposeApi {
                table: sym!(b"xkb_compose_table_new_from_locale\0"),
                table_unref: sym!(b"xkb_compose_table_unref\0"),
                new: sym!(b"xkb_compose_state_new\0"),
                unref: sym!(b"xkb_compose_state_unref\0"),
                feed: sym!(b"xkb_compose_state_feed\0"),
                status: sym!(b"xkb_compose_state_get_status\0"),
                utf8: sym!(b"xkb_compose_state_get_utf8\0"),
                reset: sym!(b"xkb_compose_state_reset\0"),
            }))();
            Some(Api {
                compose,
                context_new: sym!(b"xkb_context_new\0"),
                context_unref: sym!(b"xkb_context_unref\0"),
                keymap_from_string: sym!(b"xkb_keymap_new_from_string\0"),
                keymap_from_names: sym!(b"xkb_keymap_new_from_names\0"),
                keymap_unref: sym!(b"xkb_keymap_unref\0"),
                key_repeats: sym!(b"xkb_keymap_key_repeats\0"),
                syms_by_level: sym!(b"xkb_keymap_key_get_syms_by_level\0"),
                state_new: sym!(b"xkb_state_new\0"),
                state_unref: sym!(b"xkb_state_unref\0"),
                update_mask: sym!(b"xkb_state_update_mask\0"),
                one_sym: sym!(b"xkb_state_key_get_one_sym\0"),
                utf32: sym!(b"xkb_state_key_get_utf32\0"),
                key_layout: sym!(b"xkb_state_key_get_layout\0"),
                sym_to_utf32: sym!(b"xkb_keysym_to_utf32\0"),
                _lib: lib,
            })
        }
    })
    .as_ref()
}

/// The character a keysym stands for, by the library's table.
pub(crate) fn keysym_char(sym: u32) -> Option<char> {
    // SAFETY: a pure function of the keysym.
    char::from_u32(unsafe { (api()?.sym_to_utf32)(sym) }).filter(|c| !c.is_control())
}

/// libxkbcommon-x11 (xkbcommon-x11.h), a package of its own on some systems.
struct X11Api {
    setup: unsafe extern "C" fn(Ptr, u16, u16, c_int, *mut u16, *mut u16, *mut u8, *mut u8) -> c_int,
    core_device: unsafe extern "C" fn(Ptr) -> i32,
    keymap_from_device: unsafe extern "C" fn(Ptr, Ptr, i32, c_int) -> Ptr,
    _lib: Library,
}

fn x11_api() -> Option<&'static X11Api> {
    static API: OnceLock<Option<X11Api>> = OnceLock::new();
    API.get_or_init(|| {
        // SAFETY: as in `api`; it links the same libxkbcommon.so.0.
        unsafe {
            let lib = Library::new("libxkbcommon-x11.so.0").ok()?;
            Some(X11Api {
                setup: *lib.get(b"xkb_x11_setup_xkb_extension\0").ok()?,
                core_device: *lib.get(b"xkb_x11_get_core_keyboard_device_id\0").ok()?,
                keymap_from_device: *lib.get(b"xkb_x11_keymap_new_from_device\0").ok()?,
                _lib: lib,
            })
        }
    })
    .as_ref()
}

/// A key in the user's layout, or in the US layout without a keymap; whether it autorepeats. `compose`: the key produces
/// text here and now, so it takes part in dead-key composition (a release, or a key an input method gets, does not).
pub(crate) fn decode(keymap: Option<&Keyboard>, evdev: u32, mods: u32, compose: bool) -> (Key, bool) {
    match keymap {
        Some(k) => k.key(evdev, mods, compose),
        None => {
            let mut k = Key::plain(keymap::evdev_key(evdev, mods & keymap::SHIFT != 0), mods);
            k.base = keymap::evdev_key(evdev, false);
            (k, true)
        }
    }
}

/// One compiled keymap and its state; owned by the pump thread.
pub(crate) struct Keyboard {
    api: &'static Api,
    context: Ptr,
    keymap: Ptr,
    state: Ptr,
    compose: Option<(&'static ComposeApi, Ptr)>,
}

// The pointers are only used by the thread that owns the Keyboard (the pump);
// moving them between threads is allowed by libxkbcommon.
unsafe impl Send for Keyboard {}

/// XKB_KEYMAP_FORMAT_TEXT_V1
const FORMAT_TEXT_V1: c_int = 1;
/// evdev code → XKB keycode
pub(crate) const EVDEV_OFFSET: u32 = 8;

impl Keyboard {
    fn build(compile: impl FnOnce(&Api, Ptr) -> Ptr) -> Option<Self> {
        let api = api()?;
        // SAFETY: xkbcommon objects are created and released in pairs here and in Drop.
        unsafe {
            let context = (api.context_new)(0);
            if context.is_null() {
                return None;
            }
            let keymap = compile(api, context);
            if keymap.is_null() {
                (api.context_unref)(context);
                return None;
            }
            let state = (api.state_new)(keymap);
            if state.is_null() {
                (api.keymap_unref)(keymap);
                (api.context_unref)(context);
                return None;
            }
            let compose = api.compose.as_ref().and_then(|c| {
                let locale = ["LC_ALL", "LC_CTYPE", "LANG"].into_iter()
                    .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
                    .unwrap_or_else(|| "C".into());
                let locale = CString::new(locale).ok()?;
                let table = (c.table)(context, locale.as_ptr(), 0);
                if table.is_null() { return None; }
                let state = (c.new)(table, 0);
                (c.table_unref)(table);
                (!state.is_null()).then_some((c, state))
            });
            Some(Keyboard { api, context, keymap, state, compose })
        }
    }
    /// The `wl_keyboard.keymap` text (XKB_KEYMAP_FORMAT_TEXT_V1, NUL-terminated within `size`).
    pub(crate) fn from_text(text: &[u8]) -> Option<Self> {
        let end = text.iter().position(|&b| b == 0).unwrap_or(text.len());
        let s = CString::new(&text[..end]).ok()?;
        // SAFETY: `s` outlives the call; the context is valid.
        Self::build(|api, ctx| unsafe { (api.keymap_from_string)(ctx, s.as_ptr(), FORMAT_TEXT_V1, 0) })
    }
    /// The X server's own keymap, whatever setxkbmap or xmodmap made of it.
    pub(crate) fn from_x11(display: &str) -> Option<Self> {
        let x11 = x11_api()?;
        let conn = XcbConnection::connect(display).ok()?;
        let null = std::ptr::null_mut;
        // SAFETY: a live xcb connection; the version outputs are optional.
        let device = unsafe {
            if (x11.setup)(conn.raw(), 1, 0, 0, null(), null(), null().cast(), null().cast()) == 0 { return None; }
            (x11.core_device)(conn.raw())
        };
        if device < 0 { return None; }
        // SAFETY: the connection outlives the call and the keymap keeps no reference to it.
        Self::build(|_, ctx| unsafe { (x11.keymap_from_device)(ctx, conn.raw(), device, 0) })
    }
    /// A keymap from the root window's `_XKB_RULES_NAMES` (rules, model, layout, variant and options, each
    /// NUL-terminated) and the installed XKB data: the layout without libxkbcommon-x11.
    pub(crate) fn from_rules(property: &[u8]) -> Option<Self> {
        let mut names = property.split(|&b| b == 0).map(|n| CString::new(n).unwrap_or_default());
        let names: [CString; 5] = std::array::from_fn(|_| names.next().unwrap_or_default());
        let [rules, model, layout, variant, options] = names.each_ref().map(|n| n.as_ptr());
        let rules = RuleNames { rules, model, layout, variant, options };
        // SAFETY: the strings and `rules` outlive the call.
        Self::build(|api, ctx| unsafe { (api.keymap_from_names)(ctx, &rules, 0) })
    }
    /// `wl_keyboard.modifiers`
    pub(crate) fn update_mask(&mut self, depressed: u32, latched: u32, locked: u32, group: u32) {
        // SAFETY: `state` is valid while self lives.
        unsafe { (self.api.update_mask)(self.state, depressed, latched, locked, 0, 0, group) };
    }
    /// The `state` of an X key event: the effective modifiers, and the group in bits 13 and 14.
    pub(crate) fn set_x11_state(&mut self, state: u16) {
        self.update_mask((state & 0xff).into(), 0, 0, (state >> 13 & 3).into());
    }
    pub(crate) fn reset_compose(&mut self) {
        if let Some((c, state)) = self.compose {
            // SAFETY: live compose state owned by this pump.
            unsafe { (c.reset)(state) };
        }
    }

    /// None keeps the layout text. A composing key must not produce text or autorepeat.
    fn compose(&self, sym: u32) -> Option<String> {
        let (c, state) = self.compose?;
        // SAFETY: the pump owns the live state. Query the required byte length before
        // writing into a buffer with space for the trailing NUL.
        unsafe {
            if (c.feed)(state, sym) == 0 { return None; }
            match (c.status)(state) {
                1 => Some(String::new()), // COMPOSING
                2 => { // COMPOSED
                    let len = (c.utf8)(state, std::ptr::null_mut(), 0);
                    let mut bytes = vec![0; len.max(0) as usize + 1];
                    let n = (c.utf8)(state, bytes.as_mut_ptr().cast(), bytes.len());
                    (c.reset)(state);
                    if n <= 0 || n != len { return None; }
                    bytes.pop();
                    String::from_utf8(bytes).ok()
                }
                3 => { (c.reset)(state); None } // CANCELLED
                _ => None,
            }
        }
    }

    /// An evdev key in the current state: its app.ts id, its text, its unshifted base
    /// character, whether it autorepeats. `mods` are the Lapis bits for the key; `compose` as in [`decode`].
    fn key(&self, evdev: u32, mods: u32, compose: bool) -> (Key, bool) {
        let code = evdev + EVDEV_OFFSET;
        // SAFETY: valid state / keymap; `syms` points into the keymap and is read before any change.
        let (sym, utf32, base_sym, repeats) = unsafe {
            let sym = (self.api.one_sym)(self.state, code);
            let utf32 = (self.api.utf32)(self.state, code);
            let layout = (self.api.key_layout)(self.state, code);
            let mut syms: *const u32 = std::ptr::null();
            let n = (self.api.syms_by_level)(self.keymap, code, if layout == u32::MAX { 0 } else { layout }, 0, &mut syms);
            let base = if n > 0 && !syms.is_null() { *syms } else { 0 };
            (sym, utf32, base, (self.api.key_repeats)(self.keymap, code) != 0)
        };
        let text = char::from_u32(utf32).filter(|c| utf32 != 0 && !c.is_control());
        // Keypad digits and the keysyms of older layouts (Cyrillic, Greek, ...) are characters by name only.
        let id = |sym| match keymap::keysym_key(sym) {
            // SAFETY: a pure function of the keysym.
            0 => char::from_u32(unsafe { (self.api.sym_to_utf32)(sym) }).filter(|c| !c.is_control()).map_or(0, |c| c as u32),
            id => id,
        };
        let base = char::from_u32(id(base_sym))
            .filter(|c| !c.is_control())
            .map_or(0, |c| c.to_lowercase().next().unwrap_or(c) as u32);
        let base = keymap::command_base(base, keymap::evdev_key(evdev, false));
        let mut key = Key { id: id(sym), mods, text: text.into(), base, x11: None, code: 0 };
        if compose {
            if let Some(result) = self.compose(sym) {
                let Some(first) = result.chars().next() else { return (Key::default(), false) };
                if key.id == 0 { key.id = first as u32; }
                key.text = result.encode_utf16().collect::<Vec<_>>().as_slice().into();
            }
        }
        (key, repeats)
    }
}

impl Drop for Keyboard {
    fn drop(&mut self) {
        // SAFETY: each object was created once in `build` and is released once.
        unsafe {
            if let Some((c, state)) = self.compose { (c.unref)(state); }
            (self.api.state_unref)(self.state);
            (self.api.keymap_unref)(self.keymap);
            (self.api.context_unref)(self.context);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keymap::*;

    pub(super) fn layout(layout: &str, variant: &str) -> Option<Keyboard> {
        Keyboard::from_rules(format!("evdev\0pc105\0{layout}\0{variant}\0\0").as_bytes())
    }

    /// XKB real modifier masks of the default keymaps (Shift, Lock, Control, Mod1 …).
    const MASK_SHIFT: u32 = 1;
    const MASK_CTRL: u32 = 4;

    #[test]
    #[ignore = "NOT RUN: no libxkbcommon.so.0 with /usr/share/X11/xkb on the gate hosts: cargo test -p lapis-host -- --ignored"]
    fn xkb_layouts_give_text_named_keys_and_command_bases() {
        let mut us = layout("us", "").expect("libxkbcommon with the us layout");
        assert_eq!(us.key(30, 0, true).0, Key { id: 'a' as u32, mods: 0, text: Some('a').into(), base: 'a' as u32, x11: None, code: 0 });
        us.update_mask(MASK_SHIFT, 0, 0, 0);
        let (k, _) = us.key(30, SHIFT, true);
        assert_eq!((k.id, k.text, k.base), ('A' as u32, Some('A').into(), 'a' as u32));
        assert_eq!(us.key(2, SHIFT, true).0.text, Some('!').into());
        us.update_mask(MASK_CTRL, 0, 0, 0);
        let (k, _) = us.key(46, CONTROL, true); // Ctrl+C: no text, base 'c'
        assert_eq!((k.id, k.text, k.base), ('c' as u32, None.into(), 'c' as u32));
        us.update_mask(0, 0, 0, 0);
        assert_eq!(us.key(14, 0, true).0.id, K_BACKSPACE);
        assert_eq!(us.key(28, 0, true).0.text, None.into(), "Enter is a named key, not text");
        assert!(us.key(30, 0, true).1, "letters repeat");
        assert!(!us.key(42, 0, true).1, "Shift does not");
        assert_eq!(us.key(42, 0, true).0.id, K_SHIFT);

        // German: Y and Z swap, the key right of 0 is ß.
        let de = layout("de", "").expect("de layout");
        assert_eq!(de.key(21, 0, true).0.text, Some('z').into());
        assert_eq!(de.key(44, 0, true).0.text, Some('y').into());
        assert_eq!(de.key(12, 0, true).0.id, 'ß' as u32);
        // Russian: Cyrillic text; shortcuts take the Latin letter at the key's place.
        let ru = layout("ru", "").expect("ru layout");
        let (k, _) = ru.key(33, 0, true);
        assert_eq!((k.id, k.text, k.base), ('а' as u32, Some('а').into(), 'f' as u32));
        assert_eq!(ru.key(51, 0, true).0.base, 'б' as u32, "no letter at that place");

        // An X event's state: Shift 1, Lock 2, Control 4, Mod2 (NumLock) 0x10, Mod5 (AltGr) 0x80, the group << 13.
        let mut x = layout("us,ru", "").expect("two layouts");
        let mut typed = |code, state| { x.set_x11_state(state); let k = x.key(code, 0, true).0; (k.id, k.text) };
        let text = |c: char| (c as u32, Some(c).into());
        assert_eq!(typed(30, 2), text('A'), "Caps Lock");
        assert_eq!(typed(30, 3), text('a'), "Caps Lock and Shift");
        assert_eq!(typed(33, 1 << 13), text('а'), "the second group");
        assert_eq!(typed(46, 1 << 13 | 4), ('с' as u32, None.into()), "Ctrl keeps the key's identity");
        assert_eq!(typed(79, 0x10), text('1'), "the keypad with NumLock");
        assert_eq!(typed(79, 0), (K_END, None.into()), "the keypad without it");
        let mut de = layout("de", "").expect("de layout");
        de.set_x11_state(0x80);
        assert_eq!(de.key(16, 0, true).0.text, Some('@').into(), "AltGr+Q");
        assert_eq!(de.key(100, 0, true).0.id, 0, "AltGr itself is no Alt");

        // A keymap as text (what wl_keyboard.keymap sends), NUL-terminated.
        assert!(Keyboard::from_text(b"xkb_keymap { not a keymap \0").is_none());
    }
}

#[test]
#[ignore = "NOT RUN: no libxkbcommon.so.0 with the us intl layout and compose data on the gate hosts"]
fn dead_acute_composes_on_key_press() {
    let keyboard = tests::layout("us", "intl").unwrap();
    let _ = keyboard.key(40, 0, true);
    let _ = keyboard.key(40, 0, false);
    assert_eq!(keyboard.key(18, 0, true).0.text, Some('é').into());
}
