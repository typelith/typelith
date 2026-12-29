//! Native popup contents shared by xdg_popup and override-redirect. Both
//! protocols own placement and grabs. The engine supplies shaped label masks.
use crate::{keys::*, menu::*};

/// Points, as are the pointer positions; the pixels follow `Popup::scale`.
pub(super) const WIDTH: usize = 288;
const ROW: usize = 30;
const LIMIT: usize = 12;
const BACK: usize = usize::MAX;

pub(crate) struct Popup {
    pub menu: Menu,
    action: Option<super::atspi::tree::PopupAction>,
    published: Option<(i32, Option<usize>, usize)>,
    masks: Vec<Vec<u8>>,
    page: Vec<usize>,
    parent: i32,
    first: usize,
    focus: Option<usize>,
    pub height: usize,
    /// Device pixels per point.
    pub scale: f64,
}

impl Popup {
    /// `label(text, width, height, scale)`: the coverage mask of one row in device pixels.
    pub fn new(menu: Menu, scale: f64, mut label: impl FnMut(&str, usize, usize, f64) -> Vec<u8>) -> Self {
        let (width, row) = (device(WIDTH, scale), row_pixels(scale));
        let mut masks = Vec::new();
        let mut height = 0;
        for (i, e) in menu.items.iter().enumerate() {
            let mark = match (e.flags & CHECKED != 0, e.flags & RADIO != 0) {
                (true, true) => "(*) ",
                (false, true) => "( ) ",
                (true, false) => "[x] ",
                _ if e.flags & CHECKABLE != 0 => "[ ] ",
                _ => "",
            };
            let tail = if e.flags & SUBMENU != 0 { ">" } else { &e.shortcut };
            masks.push(label(&format!("{mark}{}    {tail}", e.title), width, row, scale));
            if e.flags & SUBMENU != 0 {
                height = height.max(1 + menu.items.iter().filter(|c| c.parent == i as i32).count());
            }
        }
        masks.push(label("<", width, row, scale));
        height = ROW
            * height
                .max(menu.items.iter().filter(|c| c.parent == -1).count())
                .min(LIMIT);
        let mut p = Self {
            action: None,
            published: None,
            menu,
            masks,
            page: vec![],
            parent: -1,
            first: 0,
            focus: None,
            height,
            scale,
        };
        p.enter(-1);
        p
    }
    /// The size of the buffer `paint` fills.
    pub fn pixels(&self) -> (usize, usize) {
        (device(WIDTH, self.scale), device(self.height, self.scale))
    }
    fn enter(&mut self, parent: i32) {
        self.parent = parent;
        self.page.clear();
        if parent >= 0 {
            self.page.push(BACK);
        }
        self.page.extend(
            self.menu
                .items
                .iter()
                .enumerate()
                .filter_map(|(i, e)| (e.parent == parent).then_some(i)),
        );
        self.first = 0;
        self.focus = None;
    }
    fn enabled(&self, pos: usize) -> bool {
        let i = self.page[pos];
        i == BACK || self.menu.items[i].flags & (SEPARATOR | DISABLED) == 0
    }
    pub fn motion(&mut self, x: f64, y: f64) {
        let pos = self.first + y as usize / ROW;
        self.focus = ((0. ..WIDTH as f64).contains(&x)
            && (0. ..self.height as f64).contains(&y)
            && pos < self.page.len()
            && self.enabled(pos))
        .then_some(pos);
    }
    /// Some(0) cancels, Some(id) chooses, None keeps the grab.
    pub fn key(&mut self, key: u32) -> Option<u64> {
        match key {
            K_ESCAPE => return Some(0),
            K_LEFT if self.parent >= 0 => self.enter(-1),
            K_UP | K_DOWN => {
                let n = self.page.len();
                let mut pos = self.focus.unwrap_or(if key == K_DOWN { n - 1 } else { 0 });
                for _ in 0..n {
                    pos = (pos + if key == K_DOWN { 1 } else { n - 1 }) % n;
                    if self.enabled(pos) {
                        self.focus = Some(pos);
                        self.first = self.first.min(pos).max((pos + 1).saturating_sub(LIMIT));
                        break;
                    }
                }
            }
            K_ENTER | 32 | K_RIGHT => {
                let i = self.page[self.focus?];
                if i == BACK {
                    self.enter(-1);
                } else if self.menu.items[i].flags & SUBMENU != 0 {
                    self.enter(i as i32);
                } else if key != K_RIGHT {
                    return Some(self.menu.items[i].id);
                }
            }
            _ => {}
        }
        None
    }
    pub fn accessible(&mut self, action: super::atspi::tree::PopupAction) {
        self.action = Some(action);
    }
    pub fn activate(&mut self, item: u32, click: bool) -> Option<u64> {
        let index = if item == 129 {
            BACK
        } else {
            item.checked_sub(1)? as usize
        };
        let pos = self.page.iter().position(|&i| i == index)?;
        if !self.enabled(pos) {
            return None;
        }
        self.focus = Some(pos);
        self.first = self.first.min(pos).max((pos + 1).saturating_sub(LIMIT));
        if click {
            self.key(K_ENTER)
        } else {
            None
        }
    }
    pub fn finish(self, row: u64) {
        if self.published.is_some() {
            if let Some(a) = crate::a11y::linux_adapter() {
                a.popup(None);
            }
        }
        self.menu.select(row);
    }
    fn publish(&mut self) {
        use accesskit::{Action, Node, NodeId, Rect, Role, Toggled};
        let state = (self.parent, self.focus, self.first);
        if self.published == Some(state) {
            return;
        }
        let Some(action) = self.action.clone() else { return };
        let Some(adapter) = crate::a11y::linux_adapter() else {
            return;
        };
        self.published = Some(state);
        // App semantic ids grow from 1. Use a disjoint descending block per request.
        let base = u64::MAX - u64::from(self.menu.request) * 256;
        let mut root = Node::new(Role::Menu);
        let mut nodes = vec![];
        let mut focus = NodeId(base);
        let [x, y] = self.menu.point;
        root.set_bounds(Rect::new(x, y, x + WIDTH as f64, y + self.height as f64));
        for (pos, &i) in self.page.iter().enumerate() {
            let id = NodeId(base - if i == BACK { 129 } else { i as u64 + 1 });
            root.push_child(id);
            if self.focus == Some(pos) {
                focus = id;
            }
            let item = self.menu.items.get(i);
            let flags = item.map_or(0, |e| e.flags);
            let mut node = Node::new(if flags & SEPARATOR != 0 {
                Role::Splitter
            } else if flags & RADIO != 0 {
                Role::MenuItemRadio
            } else if flags & CHECKABLE != 0 {
                Role::MenuItemCheckBox
            } else {
                Role::MenuItem
            });
            node.set_label(item.map_or("Back", |e| &e.title));
            if flags & CHECKABLE != 0 {
                node.set_toggled(if flags & CHECKED != 0 {
                    Toggled::True
                } else {
                    Toggled::False
                });
            }
            if self.enabled(pos) {
                node.add_action(Action::Focus);
                node.add_action(Action::Click);
            } else {
                node.set_disabled();
            }
            let top = y + (pos as f64 - self.first as f64) * ROW as f64;
            node.set_bounds(Rect::new(x, top, x + WIDTH as f64, top + ROW as f64));
            nodes.push((id, node));
        }
        nodes.insert(0, (NodeId(base), root));
        adapter.popup(Some(super::atspi::tree::PopupTree { nodes, focus, action }));
    }
    pub fn paint(&mut self, data: &mut Vec<u8>) {
        self.publish();
        data.clear();
        let (width, height) = self.pixels();
        data.resize(height * width * 4, 255);
        for (pos, &i) in self.page.iter().enumerate().skip(self.first).take(LIMIT) {
            // Each edge is rounded by itself, so the rows fill the buffer at a fractional scale too.
            let [top, bottom] = [0, 1].map(|n| device((pos - self.first + n) * ROW, self.scale));
            let row = &mut data[top * width * 4..bottom * width * 4];
            let flags = self.menu.items.get(i).map_or(0, |e| e.flags);
            if flags & SEPARATOR != 0 {
                let line = self.scale.round().max(1.) as usize * width;
                for px in row.as_chunks_mut::<4>().0.iter_mut().skip((bottom - top) / 2 * width).take(line) {
                    px[..3].fill(210);
                }
                continue;
            }
            let mask = &self.masks[i.min(self.menu.items.len())];
            let (bg, fg): ([u16; 3], [u16; 3]) = if Some(pos) == self.focus {
                ([190, 99, 23], [255; 3])
            } else if flags & DISABLED != 0 {
                ([255; 3], [155; 3])
            } else if flags & DESTRUCTIVE != 0 {
                ([255; 3], [36, 36, 185])
            } else {
                ([255; 3], [30; 3])
            };
            for (px, &a) in row.as_chunks_mut::<4>().0.iter_mut().zip(mask) {
                for c in 0..3 {
                    px[c] = ((fg[c] * a as u16 + bg[c] * (255 - a as u16)) / 255) as u8;
                }
            }
        }
    }
}

fn device(points: usize, scale: f64) -> usize {
    (points as f64 * scale).round() as usize
}
/// The tallest row: a mask is cut to the row it lands in.
fn row_pixels(scale: f64) -> usize {
    (ROW as f64 * scale).ceil() as usize
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn popup_drill_down_and_back() {
        let s = std::sync::Arc::default();
        let m = Menu::decode(
            &s,
            2,
            [4., 5.],
            &[-1., 4., -1., 1., -1., 2., 2., 8.],
            ["off", "", "", "", "", "", "More", "", "", "Yes", "", ""]
                .map(String::from)
                .into(),
        )
        .unwrap();
        let mut p = Popup::new(m, 1., |_, w, h, _| vec![0; w * h]);
        p.motion(1., 2.);
        assert_eq!(p.key(K_ENTER), None);
        p.key(K_DOWN);
        p.key(K_RIGHT);
        p.motion(1., 31.);
        assert_eq!(p.key(K_ENTER), Some(4));
        p.key(K_LEFT);
        assert_eq!(p.key(K_ESCAPE), Some(0));
        let mut data = Vec::new();
        p.paint(&mut data);
        assert_eq!(data.len(), 3 * ROW * WIDTH * 4);
    }

    #[test]
    fn a_popup_has_the_pixels_of_its_window_and_the_hits_of_its_points() {
        for (scale, width, height) in [(1., 288, 60), (1.25, 360, 75), (1.5, 432, 90), (2., 576, 120)] {
            let s = std::sync::Arc::default();
            let names = ["one", "", "", "two", "", ""].map(String::from);
            let m = Menu::decode(&s, 2, [4., 5.], &[-1., 0., -1., 0.], names.into()).unwrap();
            let mut asked = vec![];
            let mut p = Popup::new(m, scale, |_, w, h, s| {
                asked.push((w, s));
                vec![255; w * h]
            });
            assert!(asked.iter().all(|&a| a == (width, scale)), "{asked:?}");
            assert_eq!(p.pixels(), (width, height));
            p.motion(287.9, 29.9);
            assert_eq!(p.focus, Some(0));
            p.motion(0., 30.);
            assert_eq!(p.focus, Some(1));
            p.motion(288., 30.);
            assert_eq!(p.focus, None);
            let mut data = Vec::new();
            p.paint(&mut data);
            assert_eq!(data.len(), width * height * 4);
            assert!(data.as_chunks::<4>().0.iter().all(|px| px[0] == 30), "every row is painted, scale {scale}");
        }
    }
}
