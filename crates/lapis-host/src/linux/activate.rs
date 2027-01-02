//! Bringing an X11 window to the front (EWMH `_NET_ACTIVE_WINDOW`), or only asking for attention. The time of the user's action goes
//! with it: a window manager compares it with what the user did last, and leaves the window behind when that is newer.
use x11rb::connection::Connection;
use x11rb::errors::ReplyError;
use x11rb::protocol::xproto::{
    AtomEnum, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _, EventMask, InputFocus, PropMode, StackMode,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

/// Changed on our own window to learn the server's time: the pump gets it with the PropertyNotify and calls [`to_front`].
pub(super) const ACTED: &[u8] = b"_LAPIS_USER_ACTION";

/// The X server time in a startup notification id: `…_TIME<ms>`.
fn time_in(token: &str) -> Option<u32> {
    token.rsplit_once("_TIME")?.1.parse().ok().filter(|t| *t != 0)
}

fn atom(conn: &RustConnection, name: &[u8]) -> Result<u32, ReplyError> {
    Ok(conn.intern_atom(false, name)?.reply()?.atom)
}
pub(super) fn tell_manager(conn: &RustConnection, root: u32, window: u32, kind: u32, data: [u32; 5]) -> Result<(), ReplyError> {
    let to = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
    conn.send_event(false, root, to, ClientMessageEvent::new(32, window, kind, data))?;
    Ok(conn.flush()?)
}

/// `action`: what the user did, with the token of whoever saw it (may be empty: then it happened just now). None: ask for attention.
pub(super) fn request(conn: &RustConnection, window: u32, action: Option<&str>) -> Result<(), ReplyError> {
    let root = conn.query_tree(window)?.reply()?.root;
    let Some(token) = action else {
        let attention = atom(conn, b"_NET_WM_STATE_DEMANDS_ATTENTION")?;
        // 1: add; 1: an ordinary application asks
        return tell_manager(conn, root, window, atom(conn, b"_NET_WM_STATE")?, [1, attention, 0, 1, 0]);
    };
    if let Some(time) = time_in(token) {
        return to_front(conn, root, window, time);
    }
    conn.change_property32(PropMode::REPLACE, window, atom(conn, ACTED)?, AtomEnum::CARDINAL, &[])?;
    Ok(conn.flush()?)
}

pub(super) fn to_front(conn: &RustConnection, root: u32, window: u32, time: u32) -> Result<(), ReplyError> {
    let active = atom(conn, b"_NET_ACTIVE_WINDOW")?;
    let supported = conn.get_property(false, root, atom(conn, b"_NET_SUPPORTED")?, AtomEnum::ATOM, 0, 1 << 16)?.reply()?;
    if supported.value32().is_some_and(|mut atoms| atoms.any(|a| a == active)) {
        return tell_manager(conn, root, window, active, [1, time, 0, 0, 0]);
    }
    // No window manager that knows the message: by hand. Mapping restores a minimized window (ICCCM 4.1.4).
    conn.map_window(window)?;
    conn.configure_window(window, &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE))?;
    conn.set_input_focus(InputFocus::PARENT, window, time)?;
    Ok(conn.flush()?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_startup_id_carries_the_time_of_the_click() {
        assert_eq!(super::time_in("gnome-shell/dunst/4711-0-host_TIME123456"), Some(123456));
        for none in ["", "_TIME", "_TIME0", "a_TIMEx", "6f1c9a"] {
            assert_eq!(super::time_in(none), None, "{none}");
        }
    }
}
