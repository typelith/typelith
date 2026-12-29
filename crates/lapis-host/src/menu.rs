//! Popups complete once (drop cancels). Menu bars stay live until replaced.
//! Both publish to the originating session, never the callback's TLS.
use crate::session::WindowHostEndpoint;
use std::sync::{Arc, Weak};

pub const RESULT: u32 = 12;
pub const SEPARATOR: u32 = 1;
pub const SUBMENU: u32 = 2;
pub const DISABLED: u32 = 4;
pub const CHECKED: u32 = 8;
pub const DESTRUCTIVE: u32 = 16;
pub const RADIO: u32 = 32;
pub const CHECKABLE: u32 = 64;

#[derive(Debug)]
pub struct Entry {
    pub id: u64,
    pub parent: i32,
    pub flags: u32,
    pub title: String,
    pub shortcut: String,
    pub icon: String,
}

pub struct Menu {
    pub(crate) request: u32,
    pub(crate) point: [f64; 2],
    pub(crate) items: Vec<Entry>,
    session: Weak<WindowHostEndpoint>,
    selected: u32,
    pub(crate) bar: bool,
}

impl Menu {
    /// Managed arrays contain (parent, flags) and (title, shortcut, icon).
    /// Leaf handles are one-based row numbers. Zero always means dismissal.
    pub fn decode(
        session: &Arc<WindowHostEndpoint>,
        request: u32,
        point: [f64; 2],
        rows: &[f64],
        strings: Vec<String>,
    ) -> Option<Self> {
        Self::parse(session, request, point, rows, strings, false)
    }

    pub fn bar(session: &Arc<WindowHostEndpoint>, request: u32, rows: &[f64], strings: Vec<String>) -> Option<Self> {
        Self::parse(session, request, [0.; 2], rows, strings, true)
    }

    fn parse(session: &Arc<WindowHostEndpoint>, request: u32, point: [f64; 2], rows: &[f64], strings: Vec<String>, bar: bool) -> Option<Self> {
        if request == 0
            || !point.into_iter().all(f64::is_finite)
            || !(2..=256).contains(&rows.len())
            || !rows.len().is_multiple_of(2)
            || strings.len() != rows.len() / 2 * 3
            || strings.iter().any(|s| s.len() > 4096 || s.contains('\0'))
        {
            return None;
        }
        let mut strings = strings.into_iter();
        let mut items: Vec<Entry> = Vec::new();
        for row in rows.as_chunks::<2>().0 {
            let parent = row[0] as i32;
            let raw = row[1] as u32;
            let flags = raw & 127;
            // Bits 7..9 identify the six standard menu bar groups.
            let role = raw >> 7;
            if parent as f64 != row[0]
                || raw as f64 != row[1]
                || (role != 0 && (!bar || role > 6 || flags & SUBMENU == 0
                    || items.iter().any(|item| item.flags >> 7 == role)))
                || (parent != -1
                    && !items
                        .get(parent as usize)
                        .is_some_and(|p| p.parent == -1 && p.flags & SUBMENU != 0))
            {
                return None;
            }
            let title = strings.next()?;
            let shortcut = strings.next()?;
            let icon = strings.next()?;
            let id = match flags & (SEPARATOR | SUBMENU) {
                SEPARATOR if flags == SEPARATOR && title.is_empty() && shortcut.is_empty() && icon.is_empty() => 0,
                SUBMENU if parent == -1 && flags & !(SUBMENU | DISABLED) == 0 && !title.is_empty() => 0,
                0 if !title.is_empty() => items.len() as u64 + 1,
                _ => return None,
            };
            items.push(Entry {
                id,
                parent,
                flags: raw,
                title,
                shortcut,
                icon,
            });
        }
        if !items.iter().any(|e| e.id != 0)
            || items
                .iter()
                .enumerate()
                .any(|(i, e)| e.flags & SUBMENU != 0 && !items.iter().any(|c| c.parent == i as i32 && c.id != 0))
        {
            return None;
        }
        Some(Self {
            request,
            point,
            items,
            session: Arc::downgrade(session),
            selected: 0,
            bar,
        })
    }

    pub(crate) fn select(mut self, id: u64) {
        if self.enabled(id) { self.selected = id as u32; }
    }

    fn enabled(&self, id: u64) -> bool {
        self.items.iter().any(|e| {
            e.id == id
                && id != 0
                && e.flags & DISABLED == 0
                && (e.parent == -1 || self.items[e.parent as usize].flags & DISABLED == 0)
        })
    }

    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn activate(&self, id: u64) {
        if self.bar && self.enabled(id) { self.emit(id as u32); }
    }

    fn emit(&self, row: u32) {
        if let Some(session) = self.session.upgrade() {
            session.push_input(crate::input::Input {
                kind: RESULT,
                id: self.request.into(),
                a: row.into(),
                ..Default::default()
            });
        }
    }
}

impl Drop for Menu {
    fn drop(&mut self) {
        if !self.bar { self.emit(self.selected); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::input::{drain_inputs, push_input};

    #[test]
    fn menu_order_and_row_handles() {
        let s = Arc::default();
        let make = |id| {
            Menu::decode(
                &s,
                id,
                [0., 1.],
                &[-1., 2., 0., 120., -1., 1., -1., 4.],
                ["More", "", "", "删除", "Mod+D", "trash", "", "", "", "Copy", "", ""]
                    .map(String::from)
                    .into(),
            )
            .unwrap()
        };
        let menu = make(42);
        assert_eq!(menu.items[1].shortcut, "Mod+D");
        assert_eq!(menu.items[1].icon, "trash");
        crate::session::with(&s, || push_input(20, 7, 0, 0., 0.));
        menu.select(2);
        drop(make(43));
        make(44).select(4);
        make(45).select(1);
        crate::session::with(&s, || {
            push_input(21, 7, 0, 0., 0.);
            assert_eq!(
                drain_inputs().iter().map(|e| (e.kind, e.id, e.a)).collect::<Vec<_>>(),
                [
                    (20, 7, 0.),
                    (RESULT, 42, 2.),
                    (RESULT, 43, 0.),
                    (RESULT, 44, 0.),
                    (RESULT, 45, 0.),
                    (21, 7, 0.)
                ]
            );
        });
    }

    #[test]
    fn bar_activations_repeat_in_order_without_popup_cancellation() {
        let s = Arc::default();
        let rows = [-1., 258., 0., 0., 0., 4.];
        let text = || ["File", "", "", "Save", "Mod+S", "", "Delete", "", ""].map(String::from).into();
        assert!(Menu::decode(&s, 1, [0.; 2], &rows, text()).is_none());
        let bar = Menu::bar(&s, 9, &rows, text()).unwrap();
        bar.activate(2);
        bar.activate(3);
        crate::session::with(&s, || push_input(20, 7, 0, 0., 0.));
        bar.activate(1);
        bar.activate(2);
        drop(bar);
        crate::session::with(&s, || {
            assert_eq!(drain_inputs().iter().map(|e| (e.kind, e.id, e.a)).collect::<Vec<_>>(),
                [(RESULT, 9, 2.), (20, 7, 0.), (RESULT, 9, 2.)]);
        });
    }

    #[test]
    fn malformed_menu_never_queues_a_reply() {
        let s = Arc::default();
        for rows in [
            &[-1., 2., 0., 2., 1., 0.][..],
            &[0., 0.],
            &[-1., 0., 0., 0.],
            &[-1., 128.],
            &[-1., 1.5],
            &[-1., f64::NAN],
            &[-1., 2.],
            &[-1., 0.].repeat(129),
        ] {
            assert!(Menu::decode(&s, 1, [0.; 2], rows, vec!["a".into(); rows.len() / 2 * 3]).is_none());
        }
        assert!(Menu::decode(&s, 1, [0.; 2], &[-1., 0.], vec![]).is_none());
        assert!(Menu::decode(&s, 1, [f64::NAN; 2], &[-1., 0.], vec!["a".into(); 3]).is_none());
        crate::session::with(&s, || assert!(drain_inputs().is_empty()));
    }

    #[test]
    fn menu_result_wakes_the_menu_owner_session_rather_than_tls_current() {
        let target = Arc::new(crate::session::WindowHostEndpoint::default());
        let other = Arc::new(crate::session::WindowHostEndpoint::default());
        let menu = Menu::decode(&target, 77, [0., 0.], &[-1., 0.], ["Copy", "", ""].map(String::from).into()).unwrap();
        assert!(!target.take_frame_request());
        assert!(!other.take_frame_request());
        crate::session::with(&other, || {
            menu.select(1);
        });
        assert!(target.take_frame_request(), "target session must be woken");
        assert!(!other.take_frame_request(), "TLS session must not be spuriously woken");
        let got = crate::session::with(&target, drain_inputs);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].kind, got[0].id, got[0].a), (RESULT, 77, 1.));
    }
}
