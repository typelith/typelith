//! ARC native callbacks. Copy the endpoint table at registration. Never hold
//! the session lock across an AppKit callback or a UIKit notification.
use super::*;
use std::ffi::{c_char, c_int, CStr};

// Keep endpoint lookup and UTF-16 borrows inside the native call.
macro_rules! edit_export {
    ($name:ident($($arg:ident: $ty:ty),*) $(-> $ret:ty)? => $body:expr) => {
        #[no_mangle]
        extern "C" fn $name($($arg: $ty),*) $(-> $ret)? { $body }
    };
}

extern "C" {
    fn pthread_main_np() -> c_int;
}
fn on_main() -> bool {
    unsafe { pthread_main_np() != 0 }
}
fn notify(f: extern "C" fn()) {
    #[cfg(target_os = "macos")]
    crate::launcher::post_main(crate::launcher::Turn::Inside, move || f());
    #[cfg(target_os = "ios")]
    if on_main() {
        f();
    }
}

/// Function table registered by the glue (C layout; matches `LithEditPlatform` in macos.m).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct LithEditPlatform {
    /// 3
    pub version: u32,
    pub invalidate: Option<extern "C" fn()>,
    pub discard_marked: Option<extern "C" fn()>,
    /// Writes the clipboard plain text into buf (at most cap code units) and returns the full length; usize::MAX when there is no text
    pub pasteboard_read: Option<extern "C" fn(buf: *mut u16, cap: usize) -> usize>,
    /// 0: the clipboard did not take the text
    pub pasteboard_write: Option<extern "C" fn(text: *const u16, len: usize) -> c_int>,
    /// Platform word segmentation (CFStringTokenizer, with dictionaries): the word [start, end) holding pos; returns 0 for no result
    pub word_range: Option<
        extern "C" fn(
            text: *const u16,
            len: usize,
            pos: usize,
            start: *mut usize,
            end: *mut usize,
        ) -> c_int,
    >,
    /// Caret blink on / off durations (ms, `NSTextInsertionPointBlinkPeriodOn/Off`, default 500 / 500)
    pub blink_period: Option<extern "C" fn(on: *mut f64, off: *mut f64)>,
    pub pasteboard_has_text: Option<extern "C" fn() -> c_int>,
}
impl EditPlatform for LithEditPlatform {
    fn invalidate(&self) {
        if let Some(f) = self.invalidate {
            notify(f);
        }
    }
    fn discard_marked(&self) {
        if let Some(f) = self.discard_marked {
            notify(f);
        }
    }
    fn pasteboard_has_text(&self) -> bool {
        if let Some(f) = self.pasteboard_has_text {
            return on_main() && f() != 0;
        }
        #[cfg(target_os = "macos")]
        {
            crate::macos_clipboard::system().has(crate::clipboard::Kind::Text).unwrap_or(false)
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }
    fn pasteboard_read(&self) -> Option<Vec<u16>> {
        if let Some(f) = self.pasteboard_read {
            if !on_main() {
                return None;
            }
            let mut buf = Vec::new();
            for _ in 0..4 {
                let n = f(buf.as_mut_ptr(), buf.len());
                if n <= buf.len() {
                    buf.truncate(n);
                    return Some(buf);
                }
                buf = paste_buffer(n)?;
            }
            return None;
        }
        #[cfg(target_os = "macos")]
        {
            crate::macos_clipboard::system()
                .read(crate::clipboard::Kind::Text)
                .ok()
                .flatten()
                .map(|b| String::from_utf8_lossy(&b).encode_utf16().collect())
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }
    fn pasteboard_write(&self, text: &[u16]) -> bool {
        if let Some(f) = self.pasteboard_write {
            return on_main() && f(text.as_ptr(), text.len()) != 0;
        }
        #[cfg(target_os = "macos")]
        {
            let content = crate::clipboard::Content {
                text: Some(String::from_utf16_lossy(text)),
                ..Default::default()
            };
            crate::macos_clipboard::system().write(&content).is_ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }
    fn word_range(&self, text: &[u16], pos: usize) -> Option<(usize, usize)> {
        let (mut s, mut e) = (0, 0);
        (self.word_range?(text.as_ptr(), text.len(), pos, &mut s, &mut e) != 0).then_some((s, e))
    }
    fn blink_period(&self) -> Option<(f64, f64)> {
        let (mut on, mut off) = (500., 500.);
        self.blink_period?(&mut on, &mut off);
        Some((on, off))
    }
}
#[no_mangle]
unsafe extern "C" fn lith_edit_register_platform(p: *const LithEditPlatform) {
    // SAFETY: platform passes a static table, or null to revoke it.
    set_platform(
        unsafe { p.as_ref() }
            .filter(|p| p.version == 3)
            .map(|p| Arc::new(*p) as Arc<dyn EditPlatform>),
    );
}
fn units<'a>(p: *const u16, n: usize) -> &'a [u16] {
    if p.is_null() || n == 0 || u32::try_from(n).is_err() {
        return &[];
    }
    // SAFETY: the glue passes the UTF-16 buffer and length of an NSString (filled by getCharacters:range:), valid during the call
    unsafe { std::slice::from_raw_parts(p, n) }
}

fn marked_clauses(clauses: *const u32, nclauses: usize, n: usize) -> Option<Vec<(u32, u32, ClauseStyle)>> {
    let raw: &[u32] = if clauses.is_null() || nclauses == 0 {
        &[]
    } else {
        if nclauses > n || u32::try_from(n).is_err() { return None; }
        // SAFETY: the native caller provides triples, at most one per
        // UTF-16 unit. Darwin uses 64-bit usize for this 32-bit bound.
        unsafe { std::slice::from_raw_parts(clauses, nclauses * 3) }
    };
    let cs: Vec<(u32, u32, ClauseStyle)> = raw
        .chunks_exact(3)
        .map(|c| (c[0], c[1], match c[2] { 1 => ClauseStyle::TargetConverted, 2 => ClauseStyle::Converted, _ => ClauseStyle::Raw }))
        .collect();
    Some(cs)
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    fn write2(out: *mut u64, v: (u64, u64)) {
        if !out.is_null() {
            // SAFETY: the out parameter comes from the glue and holds at least 2 u64
            unsafe {
                *out = v.0;
                *out.add(1) = v.1;
            }
        }
    }

    fn write4(out: *mut f64, v: [f64; 4]) {
        if !out.is_null() {
            // SAFETY: the out parameter comes from the glue and holds at least 4 f64
            unsafe { std::ptr::copy_nonoverlapping(v.as_ptr(), out, 4) };
        }
    }

    edit_export!(lith_edit_active() -> u32 =>
        handler().map_or(0, |h| h.active()));

    edit_export!(lith_edit_has_marked() -> c_int =>
        c_int::from(handler().is_some_and(|h| h.has_marked_text())));

    /// out: 2 u64 (location, length)
    #[no_mangle]
    extern "C" fn lith_edit_marked_range(out: *mut u64) {
        write2(out, handler().map_or((NOT_FOUND, 0), |h| h.marked_range()));
    }

    /// out: 2 u64
    #[no_mangle]
    extern "C" fn lith_edit_selected_range(out: *mut u64) {
        write2(
            out,
            handler().map_or((NOT_FOUND, 0), |h| h.selected_range()),
        );
    }

    /// Writes the text clipped to the text range into buf (at most cap code units) and the actual range into actual (2 u64); returns the text length, -1 when none.
    /// Truncation does not split surrogate pairs, and the length in `actual` matches the code units written.
    #[no_mangle]
    extern "C" fn lith_edit_substring(
        loc: u64,
        len: u64,
        buf: *mut u16,
        cap: usize,
        actual: *mut u64,
    ) -> isize {
        let ask = len.min((cap as u64).saturating_add(1));
        let Some((s, r)) = handler().and_then(|h| h.substring(loc, ask)) else {
            return -1;
        };
        let n = clamp_substring_len(&s, cap, ask < len && s.len() as u64 == ask);
        if !buf.is_null() && n > 0 {
            // SAFETY: buf comes from the glue and holds at least cap u16
            unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), buf, n) };
        }
        write2(actual, (r.0, n as u64));
        n as isize
    }

    #[no_mangle]
    extern "C" fn lith_edit_set_marked(
        text: *const u16,
        n: usize,
        sel_loc: u64,
        sel_len: u64,
        repl_loc: u64,
        repl_len: u64,
        clauses: *const u32,
        count: usize,
    ) {
        if let Some(h) = handler() {
            let Some(cs) = marked_clauses(clauses, count, n) else { return };
            h.set_marked_clauses(units(text, n), (sel_loc, sel_len), (repl_loc, repl_len), &cs);
        }
    }

    edit_export!(lith_edit_insert(text: *const u16, n: usize, repl_loc: u64, repl_len: u64) =>
        if let Some(h) = handler() { h.insert_text(units(text, n), (repl_loc, repl_len)); });

    edit_export!(lith_edit_unmark() =>
        if let Some(h) = handler() { h.unmark_text(); });

    #[no_mangle]
    extern "C" fn lith_edit_shortcut(index: u32) -> c_int {
        c_int::from(COMMANDS.get(index as usize).is_some_and(|&intent| {
            handler().is_some_and(|h| h.intent(Some(intent)))
        }))
    }

    /// Selector name (UTF-8 of `NSStringFromSelector`); returns 1 if handled
    #[no_mangle]
    extern "C" fn lith_edit_command(selector: *const c_char) -> c_int {
        if selector.is_null() {
            return 0;
        }
        // SAFETY: the glue passes NUL-terminated UTF-8 (`sel_getName`), valid during the call
        let Ok(sel) = unsafe { CStr::from_ptr(selector) }.to_str() else {
            return 0;
        };
        c_int::from(handler().is_some_and(|h| h.intent(EditIntent::from_selector(sel))))
    }

    /// out: 4 f64 (window coordinates, top-left origin, points); actual: 2 u64. Returns 0 without a session
    #[no_mangle]
    extern "C" fn lith_edit_first_rect(
        loc: u64,
        len: u64,
        out: *mut f64,
        actual: *mut u64,
    ) -> c_int {
        match handler().and_then(|h| h.first_rect(loc, len)) {
            Some((r, a)) => {
                write4(out, r);
                write2(actual, a);
                1
            }
            None => 0,
        }
    }

    // Window coordinates (top-left origin, points) → index; NSNotFound when none
    edit_export!(lith_edit_char_index(x: f64, y: f64) -> u64 =>
        handler().map_or(NOT_FOUND, |h| h.character_index(x, y)));

    /// out: 4 f64 (window coordinates)
    #[no_mangle]
    extern "C" fn lith_edit_visible_rect(out: *mut f64) -> c_int {
        match handler().and_then(|h| h.visible_rect()) {
            Some(r) => {
                write4(out, r);
                1
            }
            None => 0,
        }
    }

    /// out: 4 f64 (window coordinates)
    #[no_mangle]
    extern "C" fn lith_edit_caret_rect(out: *mut f64) -> c_int {
        match handler().and_then(|h| h.caret_rect()) {
            Some(r) => {
                write4(out, r);
                1
            }
            None => 0,
        }
    }

    // Key routing: flags are `KEY_*` bits, base is the first character without modifiers (lowercase), after_ts ≠ 0 means TS replied "unhandled"
    edit_export!(lith_edit_surface_binding(id: u32, mods: u32, base: u32) -> c_int =>
        c_int::from(handler().is_some_and(|h| h.surface_binding(id, mods, base))));
    edit_export!(lith_edit_route(flags: u32, base: u32, after_ts: c_int) -> u32 =>
        handler().map_or(ROUTE_TS, |h| h.route(flags, base, after_ts != 0)));

    edit_export!(lith_edit_begin_key() =>
        if let Some(h) = handler() { h.begin_key(); });

    edit_export!(lith_edit_end_key() -> u32 =>
        handler().map_or(0, |h| h.end_key()));

    // Enabled state bits of the context menu (lapis-edit `surface::MENU_*`)
    edit_export!(lith_edit_menu_state() -> u32 =>
        handler().map_or(0, |h| h.menu_state()));

    edit_export!(lith_edit_window_key(key: c_int) =>
        if let Some(h) = handler() { h.window_key(key != 0); }
        else { current().set_window_key(key != 0); });

    // The newest input token TS has answered, and whether the last edit left something for TS to finish (`edit_route`).
    edit_export!(lith_edit_answered() -> u64 => answered());
    edit_export!(lith_edit_press_at(x: f64, y: f64, first: c_int) -> c_int =>
        c_int::from(handler().is_some_and(|h| h.press_at(x, y, first != 0))));
    edit_export!(lith_edit_field() -> u64 => handler().map_or(0, |h| h.active_session()));
    edit_export!(lith_edit_watch(token: u64) => crate::text_edit::watch(token, crate::text_edit::PATIENCE));
    edit_export!(lith_edit_take_typed() -> c_int =>
        c_int::from(handler().is_some_and(|h| h.take_typed())));
    edit_export!(lith_edit_take_unsettled() -> c_int =>
        c_int::from(handler().is_some_and(|h| h.take_unsettled())));

    /// Takes one TS reply: returns 1 and writes token / handled; 0 when none
    #[no_mangle]
    extern "C" fn lith_edit_key_reply(token: *mut u64, handled: *mut c_int) -> c_int {
        match handler().and_then(|h| h.take_key_reply()) {
            Some((t, done)) => {
                if !token.is_null() {
                    // SAFETY: the out parameter comes from the glue
                    unsafe { *token = t };
                }
                if !handled.is_null() {
                    // SAFETY: as above
                    unsafe { *handled = c_int::from(done) };
                }
                1
            }
            None => 0,
        }
    }
}
#[cfg(target_os = "ios")]
pub(super) mod ios {
    use super::*;

    pub(in crate::text_edit) fn handoff<R: Send>(f: impl FnOnce() -> R + Send) -> R {
        use std::ffi::c_void;
        extern "C" {
            fn lith_edit_ios_handoff(work: extern "C" fn(*mut c_void), context: *mut c_void);
        }
        extern "C" fn perform(context: *mut c_void) {
            // The native dispatch is synchronous and calls us exactly once.
            let work = unsafe { &mut *context.cast::<&mut dyn FnMut()>() };
            work();
        }
        let session = current();
        let mut input = Some(f);
        let mut output = None;
        let mut work = || {
            output = Some(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                crate::session::with(&session, input.take().unwrap())
            })));
        };
        let mut work: &mut dyn FnMut() = &mut work;
        // No callback context outlives this stack frame. No editor lock is held.
        unsafe { lith_edit_ios_handoff(perform, std::ptr::from_mut(&mut work).cast()) };
        output.unwrap().unwrap_or_else(|e| std::panic::resume_unwind(e))
    }

    // Every UITextInput entry point is Main-only. Layout preparation is
    // deliberately separate and only reads the packet-owned copy on T0.
    fn main_handler() -> Option<Arc<dyn IosTextInputHandler>> {
        on_main().then(ios_handler).flatten()
    }
    /// Function table registered by the UIKit glue (Rust → UIKit; C layout, matches `LithEditIosPlatform` in `include/lith_edit_ios.h`).
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct LithEditIosPlatform {
        /// 1
        pub version: u32,
        /// `inputDelegate` notification: 1 textWillChange, 2 textDidChange, 3 selectionWillChange, 4 selectionDidChange
        pub notify: Option<extern "C" fn(sid: u64, what: u32)>,
        /// View effect: 1 open view (arg = kind), 2 become first responder, 3 close view (arg = 1 wait for the keyboard to hide), 4 traits changed, 5 composition changed, 6 single-line Enter
        pub effect: Option<extern "C" fn(sid: u64, op: u32, arg: u32)>,
        /// Queues the pump on the main thread (`DispatchQueue.main.async { lith_edit_ios_pump() }`); callable from any thread
        pub schedule_pump: Option<extern "C" fn()>,
    }
    impl IosPlatform for LithEditIosPlatform {
        fn notify(&self, sid: u64, what: u32) {
            if let Some(f) = self.notify {
                f(sid, what);
            }
        }
        fn effect(&self, sid: u64, op: u32, arg: u32) {
            if let Some(f) = self.effect {
                f(sid, op, arg);
            }
        }
        fn schedule_pump(&self) {
            if let Some(f) = self.schedule_pump {
                f();
            }
        }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_edit_ios_register(p: *const LithEditIosPlatform) {
        set_ios_platform(
            unsafe { p.as_ref() }
                .filter(|p| p.version == 1)
                .map(|p| Arc::new(*p) as Arc<dyn IosPlatform>),
        );
    }

    // ───────── UIKit → Rust: UITextInput ─────────

    fn edit(sid: u64, f: impl FnOnce(&dyn IosTextInputHandler, u64) + Send + 'static) {
        if let Some(h) = main_handler() { order_ios::edit(&*h, sid, Box::new(f)); }
    }

    fn write_i64(out: *mut i64, v: &[i64]) {
        if !out.is_null() {
            // SAFETY: the out parameter comes from the glue; its length is fixed as each function documents
            unsafe { std::ptr::copy_nonoverlapping(v.as_ptr(), out, v.len()) };
        }
    }

    fn write_f64(out: *mut f64, v: &[f64]) {
        if !out.is_null() {
            // SAFETY: as above
            unsafe { std::ptr::copy_nonoverlapping(v.as_ptr(), out, v.len()) };
        }
    }

    fn cstr<'a>(p: *const c_char) -> Option<&'a str> {
        if p.is_null() {
            return None;
        }
        // SAFETY: the glue passes NUL-terminated UTF-8 (`NSStringFromSelector` / `sel_getName`), valid during the call
        unsafe { CStr::from_ptr(p) }.to_str().ok()
    }

    edit_export!(lith_edit_ios_active() -> u64 =>
        main_handler().map_or(0, |h| h.active()));

    #[no_mangle]
    extern "C" fn lith_edit_ios_snapshot(sid: u64, out: *mut LithEditSnapshot) -> c_int {
        let Some(v) = main_handler().and_then(|h| h.snapshot(sid)) else { return 0 };
        if out.is_null() { return 0 }
        // SAFETY: caller provides one writable LithEditSnapshot.
        unsafe { out.write(v) };
        1
    }

    /// Writes the text into buf (at most cap code units) and returns the full length; -1 when none (invalid range, no session). When the full length exceeds cap the caller grows buf and calls again.
    #[no_mangle]
    extern "C" fn lith_edit_ios_text(sid: u64, s: i64, e: i64, buf: *mut u16, cap: usize) -> isize {
        let Some(t) = main_handler().and_then(|h| h.text_in_range(sid, s, e)) else {
            return -1;
        };
        let n = t.len().min(cap);
        if !buf.is_null() && n > 0 {
            // SAFETY: buf comes from the glue and holds at least cap u16
            unsafe { std::ptr::copy_nonoverlapping(t.as_ptr(), buf, n) };
        }
        t.len() as isize
    }

    edit_export!(lith_edit_ios_insert(sid: u64, text: *const u16, n: usize) =>
        edit(sid, { let t = units(text, n).to_vec(); move |h, sid| h.insert_text(sid, &t) }));

    edit_export!(lith_edit_ios_delete_backward(sid: u64) =>
        edit(sid, |h, sid| h.delete_backward(sid)));

    edit_export!(lith_edit_ios_replace(sid: u64, s: i64, e: i64, text: *const u16, n: usize) =>
        if let Some(h) = main_handler() { order_ios::replace(&*h, sid, s, e, units(text, n).to_vec()); });

    edit_export!(lith_edit_ios_set_selection(sid: u64, s: i64, e: i64, affinity: u32) =>
        if let Some(h) = main_handler() { order_ios::select(&*h, sid, s, e, affinity); });

    /// clauses: nclauses triples (start, end, current) of u32
    #[no_mangle]
    extern "C" fn lith_edit_ios_set_marked(
        sid: u64,
        text: *const u16,
        n: usize,
        sel_loc: u64,
        sel_len: u64,
        clauses: *const u32,
        nclauses: usize,
    ) {
        let Some(cs) = marked_clauses(clauses, nclauses, n) else { return };
        let t = units(text, n).to_vec();
        let Some(h) = main_handler() else { return };
        let mark = Box::new(move |h: &dyn IosTextInputHandler, sid| h.set_marked_text(sid, &t, sel_loc, sel_len, &cs));
        if h.snapshot(sid).is_some_and(|s| s.marked_start >= 0) { order_ios::edit(&*h, sid, mark) } else { order_ios::edit_at_caret(&*h, sid, mark) }
    }

    edit_export!(lith_edit_ios_unmark(sid: u64) =>
        edit(sid, |h, sid| h.unmark_text(sid)));

    edit_export!(lith_edit_ios_set_text(sid: u64, text: *const u16, n: usize) =>
        edit(sid, { let t = units(text, n).to_vec(); move |h, sid| h.set_text(sid, &t) }));

    edit_export!(lith_edit_ios_should_change(sid: u64, text: *const u16, n: usize) -> c_int =>
        c_int::from(main_handler().is_some_and(|h| h.should_change_text(sid, units(text, n)))));

    /// dir < 0: `position(from:offset:)`; otherwise the `UITextLayoutDirection` raw value. Returns the position or -1
    #[no_mangle]
    extern "C" fn lith_edit_ios_navigation(sid: u64, key: *const c_char, mods: u32) -> c_int {
        let Some(key) = cstr(key) else { return 0 };
        let Some(h) = main_handler() else { return 0 };
        if !key.starts_with("Arrow") { return c_int::from(h.navigation(sid, key, mods)); }
        let key = key.to_owned();
        order_ios::edit_at_caret(&*h, sid, Box::new(move |h, now| if now == sid { h.navigation(sid, &key, mods); }));
        1
    }

    edit_export!(lith_edit_ios_rtl(sid: u64, pos: i64) -> c_int =>
        c_int::from(main_handler().is_some_and(|h| h.rtl(sid, pos))));

    edit_export!(lith_edit_ios_position(sid: u64, pos: i64, dir: i64, offset: i64) -> i64 =>
        main_handler().map_or(IOS_POS_INVALID, |h| h.position(sid, pos, dir, offset)));

    edit_export!(lith_edit_ios_position_within(sid: u64, s: i64, e: i64, dir: i64) -> i64 =>
        main_handler().map_or(IOS_POS_INVALID, |h| h.position_within(sid, s, e, dir)));

    /// out: 2 i64
    #[no_mangle]
    extern "C" fn lith_edit_ios_extend(sid: u64, pos: i64, dir: i64, out: *mut i64) -> c_int {
        match main_handler().and_then(|h| h.extend(sid, pos, dir)) {
            Some((a, b)) => {
                write_i64(out, &[a, b]);
                1
            }
            None => 0,
        }
    }

    /// out: 4 f64 (view coordinates)
    #[no_mangle]
    extern "C" fn lith_edit_ios_first_rect(sid: u64, s: i64, e: i64, out: *mut f64) -> c_int {
        match main_handler().and_then(|h| h.first_rect(sid, s, e)) {
            Some(r) => {
                write_f64(out, &r);
                1
            }
            None => 0,
        }
    }

    /// out: 4 f64
    #[no_mangle]
    extern "C" fn lith_edit_ios_caret_rect(sid: u64, pos: i64, out: *mut f64) -> c_int {
        match main_handler().and_then(|h| h.caret_rect(sid, pos)) {
            Some(r) => {
                write_f64(out, &r);
                1
            }
            None => 0,
        }
    }

    /// out: cap pieces × 6 f64; returns the total piece count (when larger than cap the caller grows and calls again)
    #[no_mangle]
    extern "C" fn lith_edit_ios_selection_rects(
        sid: u64,
        s: i64,
        e: i64,
        out: *mut f64,
        cap: usize,
    ) -> usize {
        let rs = main_handler()
            .map(|h| h.selection_rects(sid, s, e))
            .unwrap_or_default();
        if !out.is_null() {
            let flat: Vec<f64> = rs
                .iter()
                .take(cap)
                .flat_map(|r| r.iter().copied())
                .collect();
            write_f64(out, &flat);
        }
        rs.len()
    }

    /// within_s < 0: unrestricted range. out: position and affinity (2 i64); 0 when none
    #[no_mangle]
    extern "C" fn lith_edit_ios_closest(
        sid: u64,
        x: f64,
        y: f64,
        within_s: i64,
        within_e: i64,
        out: *mut i64,
    ) -> c_int {
        let within = (within_s >= 0 && within_e >= 0).then_some((within_s, within_e));
        match main_handler().and_then(|h| h.closest(sid, x, y, within)) {
            Some((p, a)) => {
                write_i64(out, &[p, a as i64]);
                1
            }
            None => 0,
        }
    }

    /// out: 2 i64
    #[no_mangle]
    extern "C" fn lith_edit_ios_char_range_at(sid: u64, x: f64, y: f64, out: *mut i64) -> c_int {
        match main_handler().and_then(|h| h.character_range_at(sid, x, y)) {
            Some((a, b)) => {
                write_i64(out, &[a, b]);
                1
            }
            None => 0,
        }
    }

    edit_export!(lith_edit_ios_hit(sid: u64, x: f64, y: f64) -> c_int =>
        c_int::from(main_handler().is_some_and(|h| h.hit(sid, x, y))));

    #[no_mangle]
    extern "C" fn lith_edit_ios_can_perform(sid: u64, action: *const c_char) -> c_int {
        let Some(a) = cstr(action) else {
            return 0;
        };
        c_int::from(
            main_handler()
                .is_some_and(|h| h.can_perform(sid, a, a == "paste:" && pasteboard_has_text())),
        )
    }

    #[no_mangle]
    extern "C" fn lith_edit_ios_perform(sid: u64, action: *const c_char) -> c_int {
        let Some(a) = cstr(action) else {
            return 0;
        };
        c_int::from(
            main_handler().is_some_and(|h| {
                h.perform(sid, a, (a == "paste:").then(pasteboard_read).flatten())
            }),
        )
    }

    edit_export!(lith_edit_ios_can_become_first_responder(sid: u64) -> c_int =>
        c_int::from(main_handler().is_some_and(|h| h.can_become_first_responder(sid))));

    edit_export!(lith_edit_ios_resigned(sid: u64) =>
        if let Some(h) = main_handler() { h.resigned(sid); });

    /// out: [`LithTextTraits`]; returns 0 without a session
    #[no_mangle]
    extern "C" fn lith_edit_ios_traits(sid: u64, out: *mut LithTextTraits) -> c_int {
        match main_handler().and_then(|h| h.traits(sid)) {
            Some(t) => {
                if !out.is_null() {
                    // SAFETY: the out parameter comes from the glue, with the C layout above
                    unsafe { *out = t };
                }
                1
            }
            None => 0,
        }
    }

    /// Writes the `passwordRules` descriptor into buf; returns the full length
    #[no_mangle]
    extern "C" fn lith_edit_ios_password_rules(sid: u64, buf: *mut u16, cap: usize) -> usize {
        let t = main_handler()
            .map(|h| h.password_rules(sid))
            .unwrap_or_default();
        let n = t.len().min(cap);
        if !buf.is_null() && n > 0 {
            // SAFETY: buf holds at least cap u16
            unsafe { std::ptr::copy_nonoverlapping(t.as_ptr(), buf, n) };
        }
        t.len()
    }

    // The Return key went to TS as Enter.
    edit_export!(lith_edit_ios_barrier() => order_ios::barrier());

    edit_export!(lith_edit_ios_pump() =>
        if let Some(h) = main_handler() {
            h.pump();
            order_ios::drain(&*h);
        });

    #[no_mangle]
    unsafe extern "C" fn lith_edit_ios_layout(lease: *const FrameGeometry, sid: *mut u64, revision: *mut u64, out: *mut f64) -> c_int {
        // The native packet retains the lease for this entire call.
        let Some(frame) = (unsafe { lease.as_ref() }) else { return 0 };
        let s = &frame._edit;
        if frame._session != current().id || s.sid == 0 || sid.is_null() || revision.is_null() || out.is_null() {
            return 0;
        }
        let Some(layout) = ios_handler().and_then(|h| h.layout(s)) else { return 0 };
        // SAFETY: packet provides disjoint writable sid, revision and 13 doubles.
        unsafe { *sid = s.sid; *revision = s.revision; }
        write_f64(out, &layout);
        1
    }

    #[no_mangle]
    unsafe extern "C" fn lith_edit_ios_accept(lease: *const FrameGeometry, sid: u64, revision: u64) -> c_int {
        // The lease is released by the packet only after the transaction.
        let Some(frame) = (unsafe { lease.as_ref() }) else { return 0 };
        let s = &frame._edit;
        c_int::from(frame._session == current().id && (sid, revision) == (s.sid, s.revision)
            && main_handler().is_some_and(|h| h.accept(s)))
    }
}
