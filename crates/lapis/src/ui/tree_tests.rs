use super::*;
use std::{cell::RefCell, rc::Rc};
#[test]
fn markers_preserve_mount_order_without_layout_hit_or_frame_nodes() {
    use crate::ui::{producer::Producer, scene::{Command, group_id}};

    let mut u = Ui::new();
    let root = u.create_element(1);
    let [m, n] = std::array::from_fn(|_| u.create_element(K_MARKER as i32));
    let [a, b] = std::array::from_fn(|_| u.create_element(1));
    for child in [m, n, b] {
        u.insert(root, child, 0);
    }
    u.insert(root, a, n);
    assert_eq!(u.mount_link(root, 1), m);
    assert_eq!(u.mount_link(m, 3), a);
    assert_eq!(u.mount_link(a, 3), n);
    assert_eq!(u.mount_link(n, 3), b);
    assert_eq!(u.mount_link(b, 3), 0);
    assert_eq!(u.parent(n), root);
    assert_eq!(u.first_child(root), a);
    assert_eq!(u.next_sibling(a), b);
    assert_eq!(u.link(4, u.index(b)), u.index(a));

    for h in [a, b] {
        u.set_style_value(h, 0, 1, 20.);
        u.set_style_value(h, 1, 1, 20.);
    }
    u.layout(root, 100., 100.);
    assert_eq!(u.taffy.nodes[u.index(root) as usize].kids, [u.index(a), u.index(b)]);
    assert!(u.taffy.nodes.get(u.index(m) as usize).is_none());
    assert!(u.taffy.nodes.get(u.index(n) as usize).is_none());
    assert_eq!(u.hit_test(root, 5., 5.), a);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut u);
    let creates: Vec<_> = frame.commands.iter().filter_map(|c| match c {
        Command::Create(id) => Some(*id),
        _ => None,
    }).collect();
    assert_eq!(creates, [root, a, b].map(|h| group_id(h as u32)));
    let before: Vec<_> = frame.commands.iter().filter_map(|c| match c {
        Command::Insert { id, before, .. } if *id == group_id(a as u32) => Some(*before),
        _ => None,
    }).collect();
    assert_eq!(before, [group_id(b as u32)]);
    u.insert(root, n, m);
    u.remove(m);
    assert!(u.dirty().is_empty());
    assert!(u.removed().is_empty());
    assert_eq!(u.mount_link(root, 1), n);
    assert_eq!(u.mount_link(n, 3), a);
    let fresh = u.create_element(1);
    assert_eq!(u.index(fresh), m as u32 & IDX_MASK);
    assert!(!u.valid(m));
    u.insert(root, fresh, n);
    u.layout(root, 100., 100.);
    assert!(u.taffy.nodes.get(u.index(fresh) as usize).is_some());
    u.remove(root);
    assert!(!u.valid(n));
    assert_eq!(u.live_count(), 0);
}

#[test]
fn markers_do_not_split_inline_runs_or_leave_cached_text_after_removal() {
    let mut u = Ui::new();
    u.taffy.verify = true;
    let root = u.create_element(1);
    let a = u.create_text(vec![65]);
    let b = u.create_text(vec![66]);
    let m = u.create_element(K_MARKER as i32);
    for h in [a, m, b] { u.insert(root, h, 0); }
    u.layout(root, 100., 100.);
    assert_eq!(&*u.inline_text(u.index(a)), &[65, 66]);
    let separator = u.create_element(1);
    u.insert(root, separator, m);
    u.layout(root, 100., 100.);
    assert_eq!(&*u.inline_text(u.index(a)), &[65]);
    u.remove(separator);
    u.layout(root, 100., 100.);
    assert_eq!(&*u.inline_text(u.index(a)), &[65, 66]);
    let reused = u.create_element(K_MARKER as i32);
    u.insert(root, reused, m);
    u.layout(root, 100., 100.);
    assert!(u.taffy.nodes.get(u.index(reused) as usize).is_none());
    assert_eq!(u.inline_head(u.index(b)), u.index(a));
}

#[test]
fn reuse_dirty_and_owned_removed_snapshot() {
    let mut u = Ui::default();
    let p = u.create_element(1);
    let c = u.create_element(1);
    let t = u.create_text(vec![0xd800, 65, 0xdc00]);
    u.insert(p, c, 0);
    u.insert(c, t, 0);
    u.set_style_value(c, 0, 1, 25.0);
    u.layout(p, 100.0, 100.0);
    assert_eq!(u.text(t), [0xd800, 65, 0xdc00]);
    u.remove(c);
    assert!(!u.valid(t));
    assert!(!u.valid(c));
    let fresh = u.create_element(1);
    assert_eq!(fresh as u32 & IDX_MASK, c as u32 & IDX_MASK);
    assert_ne!(fresh, c);
    assert_eq!(u.removed()[0].handle, c);
    assert_eq!(u.removed()[0].size[0], 25.0);
    assert_eq!(u.kind(c), 0);
    assert_eq!(u.parent(fresh), 0);
    assert!(u.dirty().contains(&c));
    assert!(u.dirty().contains(&fresh));
    u.clear_dirty();
    assert_eq!(u.dirty_flags(fresh), 0);
    assert_eq!(u.live_count(), 2);
}
#[test]
fn event_mask_replace_remove_and_slot_reuse() {
    let mut u = Ui::default();
    let p = u.create_element(1);
    let c = u.create_element(1);
    u.insert(p, c, 0);
    u.set_event_mask(c, 1);
    u.set_event_mask(c, 1 << 9);
    assert_eq!(u.event_mask(c), 1 << 9);
    u.set_event_mask(c, 0);
    assert_eq!(u.event_mask(c), 0);
    // Gaining or losing a wheel listener (CompositorEventKind Wheel = 8) re-sends the box, which carries the wheel bit to T0.
    u.clear_dirty();
    u.set_event_mask(c, 1 << 8);
    assert_ne!(u.dirty_flags(c) & D_BOX, 0, "wheel listener added");
    u.clear_dirty();
    u.set_event_mask(c, 1 << 8 | 1);
    assert_eq!(u.dirty_flags(c) & D_BOX, 0, "wheel listener unchanged");
    u.set_event_mask(c, 0);
    assert_ne!(u.dirty_flags(c) & D_BOX, 0, "wheel listener removed");
    // TS CompositorEventKind has 19 kinds; PointerCancel = 18 must survive the mask.
    u.set_event_mask(c, 1 << 18);
    assert_eq!(u.event_mask(c), 1 << 18, "PointerCancel listener bit");
    u.set_event_mask(c, u32::MAX);
    assert_eq!(u.event_mask(c), (1 << EVENTS) - 1);
    u.remove(p);
    assert_eq!(u.live_count(), 0);
    let fresh = u.create_element(1);
    assert_eq!(fresh as u32 & 0xffffff, p as u32 & 0xffffff);
    assert_ne!(fresh, p);
    assert!(!u.valid(p));
    assert_eq!(u.event_mask(fresh), 0);
}
#[test]
fn incremental_skip_and_changed_text_matches_full() {
    let mut u = Ui::default();
    let p = u.create_element(1);
    let t = u.create_text("hello world".encode_utf16().collect::<Vec<_>>());
    u.insert(p, t, 0);
    u.layout(p, 60.0, 100.0);
    let before = u.computations;
    assert!(before > 0);
    u.clear_dirty();
    u.layout(p, 60.0, 100.0);
    assert_eq!(u.computations, before);
    assert!(u.dirty().is_empty());
    u.set_text(t, "wide text again".encode_utf16().collect::<Vec<_>>());
    u.layout(p, 60.0, 100.0);
    let b = u.node_box(t);
    let e = u.extent(t);
    u.invalidate_layout();
    u.layout(p, 60.0, 100.0);
    assert_eq!(u.node_box(t), b);
    assert_eq!(u.extent(t), e);
}
#[test]
fn moving_tree_updates_links_and_rejects_cycle_without_mutation() {
    let mut u = Ui::default();
    let p = u.create_element(1);
    let q = u.create_element(1);
    let a = u.create_element(1);
    let b = u.create_element(1);
    u.insert(p, a, 0);
    u.insert(p, b, a);
    assert_eq!(u.first_child(p), b);
    assert_eq!(u.next_sibling(b), a);
    u.insert(q, a, 0);
    assert_eq!(u.next_sibling(b), 0);
    assert_eq!(u.first_child(q), a);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| u.insert(a, q, 0))).is_err());
    assert_eq!(u.parent(a), q);
    assert_eq!(u.parent(q), 0);
}
#[test]
fn text_breaks_keep_surrogates_combining_marks_and_cjk_punctuation() {
    let mut u = Ui::default();
    let t = "你（好）文\u{301}字𠀀".encode_utf16().collect::<Vec<_>>();
    assert_eq!(u.seg_end(&t, 0, t.len() as u32), 1);
    assert_eq!(u.seg_end(&t, 1, t.len() as u32), 4);
    assert_eq!(u.seg_end(&t, 4, t.len() as u32), 6);
    assert_eq!(u.seg_end(&t, 7, t.len() as u32), 9);
    let r = u.text_lines(&[], 0.0, 16.0, 400.0);
    assert_eq!(r, [1.0, 0.0]);
    let lone = [0xd800, 65, 0xdc00];
    assert_eq!(u.run_width(&lone, 0, 3, 16.0, 400.0), 3.0 * 16.0 * 0.6);
}
struct Shaper(Rc<RefCell<usize>>);
impl TextMeasure for Shaper {
    fn advance(&mut self, _: u32, _: f64, _: u32) -> f64 {
        panic!("shaped run must use its prefix")
    }
    fn shape(&mut self, t: &[u16], _: f64, _: u32) -> Option<Vec<f64>> {
        *self.0.borrow_mut() += 1;
        Some((0..=t.len()).map(|i| i as f64 * 3.0).collect())
    }
}
#[test]
fn textarea_long_word_scans_grow_linearly() {
    use crate::ui::text_layout::SEG_UNITS;
    let scans = |n| {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let area = ui.create_element(K_TEXTAREA as i32);
        let word = vec![u16::from(b'x'); n];
        let text = ui.create_text(word.clone());
        ui.insert(root, area, 0);
        ui.insert(area, text, 0);
        ui.set_field_text(area, word).unwrap();
        ui.set_style_value(area, 0, 1, 60.0);
        SEG_UNITS.set(0);
        ui.layout(root, 400.0, 400.0);
        let layout = SEG_UNITS.replace(0);
        let (g, _) = ui.text_geometry(text).unwrap();
        assert!(g.paragraphs[0].lines.len() > 100);
        let geometry = SEG_UNITS.replace(0);
        let calls = Rc::new(RefCell::new(0));
        ui.set_measure(Some(Box::new(Shaper(calls.clone()))));
        let _ = crate::ui::text::emit(&mut ui, text, true);
        assert_eq!(*calls.borrow(), 1);
        [layout, geometry, SEG_UNITS.replace(0)]
    };
    for (small, large) in scans(2048).into_iter().zip(scans(4096)) {
        assert!(small >= 2048 && large * 10 <= small * 21, "{small} -> {large}");
    }
}
#[test]
fn shaped_prefix_owned_across_cache_growth_and_hook_replacement() {
    let calls = Rc::new(RefCell::new(0));
    let mut u = Ui::default();
    u.set_measure(Some(Box::new(Shaper(calls.clone()))));
    let t = [65, 32, 66];
    assert_eq!(u.run_width(&t, 0, 3, 16.0, 400.0), 9.0);
    assert_eq!(u.run_width(&t, 2, 3, 16.0, 400.0), 3.0);
    assert_eq!(*calls.borrow(), 1);
    for i in 0..100 {
        u.run_width(&[i], 0, 1, 16.0, 400.0);
    }
    assert_eq!(u.run_width(&t, 0, 3, 16.0, 400.0), 9.0);
    u.set_measure(None);
    assert_eq!(u.run_width(&t, 0, 3, 16.0, 400.0), 3.0 * 16.0 * 0.6);
}
#[test]
fn image_intrinsic_ratio_and_release_on_remove() {
    let mut u = Ui::default();
    let id = u
        .images
        .add(crate::image::Decoded {
            width: 2,
            height: 1,
            pixels: vec![0; 2],
        })
        .unwrap();
    let p = u.create_element(1);
    let c = u.create_element(6);
    u.set_image(c, id, 2);
    u.insert(p, c, 0);
    u.layout(p, 100.0, 100.0);
    // An image in a block keeps its natural size (a replaced element is not stretched: CSS 2 §10.3.4, Chrome;
    // class C); content sizing determines the item dimensions.
    let want = [0.0, 0.0, 2.0, 1.0];
    assert_eq!(u.node_box(c), want);
    // The ratio still holds when the width is given.
    u.set_style_value(c, 0, 1, 100.0);
    u.layout(p, 100.0, 100.0);
    assert_eq!(u.node_box(c), [0.0, 0.0, 100.0, 50.0]);
    u.remove(c);
    assert!(!u.images.valid(id));
}

pub(crate) fn capability_table(rows: &[(u32, u32, StyleProps)]) -> Vec<f64> {
    // Version 2, one query threshold (100px), empty style followed by one record
    // per style. Container condition bits are independent of state/group bits.
    let mut data = vec![-2.0, (rows.len() + 1) as f64, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 1.0, 100.0, 0.0];
    data.extend(std::iter::repeat_n(1.0, rows.len()));
    for (req, forbid, props) in rows {
        data.extend([0.0, 0.0, 0.0, 0.0, 0.0, *req as f64, *forbid as f64]);
        data.extend(props.fields());
    }
    data
}
fn container_props() -> StyleProps {
    StyleProps { mask3: M_CONTAINERTYPE, container_type: 1, ..StyleProps::default() }
}
fn query_props() -> StyleProps {
    StyleProps { mask: B_W | B_H, w_mode: 1, w: 70.0, h_mode: 1, h: 30.0, ..StyleProps::default() }
}
#[test]
fn container_queries_nearest_incremental_and_no_ancestor() {
    let mut u = Ui::default();
    u.register_styles(&capability_table(&[(0, 0, container_props()), (0x8000_0001, 0, query_props())])).unwrap();
    let root = u.create_element(1);
    let direct = u.create_element(1);
    let nested = u.create_element(1);
    let inner = u.create_element(1);
    u.set_style(root, 1);
    u.set_style(direct, 2);
    u.set_style(nested, 1);
    u.set_style(inner, 2);
    u.set_style_value(nested, 0, 1, 80.0);
    u.insert(root, direct, 0);
    u.insert(root, nested, 0);
    u.insert(nested, inner, 0);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(direct)[2], 70.0);
    assert_eq!(u.node_box(inner)[2], 80.0);
    u.layout(root, 90.0, 300.0);
    assert_eq!(u.node_box(direct)[2], 90.0);
    u.set_style_value(nested, 0, 1, 120.0);
    u.layout(root, 90.0, 300.0);
    assert_eq!(u.node_box(inner)[2], 70.0);
    // Reparenting changes the nearest query context even with stable sizes.
    u.insert(root, inner, 0);
    u.layout(root, 90.0, 300.0);
    assert_eq!(u.node_box(inner)[2], 90.0);
    u.set_style(root, 0);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(direct)[2], 200.0);
    u.set_style(root, 1);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(direct)[2], 70.0);
    let mut replacement = capability_table(&[(0, 0, container_props()), (0x8000_0001, 0, query_props())]);
    replacement[8] = 250.0;
    u.register_styles(&replacement).unwrap();
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(direct)[2], 200.0);
}
#[test]
fn container_queries_use_content_box_and_refresh_auto_height_once() {
    let mut u = Ui::default();
    u.register_styles(&capability_table(&[(0, 0, container_props()), (0x8000_0001, 0, query_props())])).unwrap();
    let root = u.create_element(1);
    let container = u.create_element(1);
    let child = u.create_element(1);
    let after = u.create_element(1);
    u.insert(root, container, 0); u.insert(container, child, 0); u.insert(root, after, 0);
    u.set_style(container, 1); u.set_style(child, 2);
    // Use explicit registered padding fields to test the content-box boundary.
    let mut contained = container_props();
    contained.mask = B_PADL | B_PADR;
    contained.pad_l = 10.0; contained.pad_r = 10.0;
    let data = capability_table(&[(0, 0, contained), (0x8000_0001, 0, query_props())]);
    u.register_styles(&data).unwrap();
    u.layout(root, 110.0, 300.0);
    assert_eq!(u.node_box(child)[2], 90.0);
    assert_eq!(u.node_box(after)[1], 0.0);
    u.layout(root, 120.0, 300.0);
    assert_eq!(u.node_box(child)[2], 70.0);
    assert_eq!(u.node_box(container)[3], 30.0);
    assert_eq!(u.node_box(after)[1], 30.0);
}
/// The layout engine resolves `@container`:
/// a container that is a flex item is measured at several widths, so its bits switch during one layout and must end at
/// its final content width. VERIFY re-runs every layout from scratch (no stale cache after a switch).
#[test]
fn container_queries_on_the_taffy_engine_follow_the_final_width() {
    let mut u = Ui::default();
    u.taffy.verify = true;
    let row = StyleProps { mask: B_DISPLAY, display: DISPLAY_FLEX as u8, ..StyleProps::default() };
    let grow = StyleProps { mask: B_GROW, grow: 1.0, ..container_props() };
    u.register_styles(&capability_table(&[(0, 0, row), (0, 0, grow), (0x8000_0001, 0, query_props())])).unwrap();
    let root = u.create_element(1);
    let side = u.create_element(1);
    let c = u.create_element(1);
    let child = u.create_element(1);
    u.set_style(root, 1);
    u.set_style(c, 2);
    u.set_style(child, 3);
    u.set_style_value(side, 0, 1, 40.0);
    u.insert(root, side, 0);
    u.insert(root, c, 0);
    u.insert(c, child, 0);
    // 200 - 40 = 160 >= 100: the query applies (70 x 30)
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(c), [40.0, 0.0, 160.0, 300.0]);
    assert_eq!(u.node_box(child), [0.0, 0.0, 70.0, 30.0]);
    // 130 - 40 = 90 < 100: it does not (the child is an empty block: full width, height 0)
    u.layout(root, 130.0, 300.0);
    assert_eq!(u.node_box(child), [0.0, 0.0, 90.0, 0.0]);
    // a sibling grows: the container's width alone changes the bits back
    u.set_style_value(side, 0, 1, 10.0);
    u.layout(root, 130.0, 300.0);
    assert_eq!(u.node_box(child), [0.0, 0.0, 70.0, 30.0]);
}
#[test]
fn contained_width_never_uses_child_intrinsic_width() {
    let mut u = Ui::default();
    u.register_styles(&capability_table(&[(0, 0, container_props())])).unwrap();
    let root = u.create_element(1); let c = u.create_element(1); let child = u.create_element(1);
    u.set_style(c, 1); u.insert(root, c, 0); u.insert(c, child, 0);
    u.set_style_value(child, 0, 1, 1000.0);
    u.layout(root, 80.0, 200.0);
    assert_eq!(u.node_box(c)[2], 80.0);
    u.set_style_value(child, 0, 1, 2000.0);
    u.layout(root, 80.0, 200.0);
    assert_eq!(u.node_box(c)[2], 80.0);
}
#[test]
fn field_sizing_content_text_updates_wrap_newlines_and_limits() {
    let mut u = Ui::default();
    let field = StyleProps { mask3: M_FIELDSIZING, field_sizing: 1, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, field)])).unwrap();
    let root = u.create_element(1); let input = u.create_element(7); let area = u.create_element(8);
    u.insert(root, input, 0); u.insert(root, area, 0);
    u.set_style(input, 1); u.set_style(area, 1);
    u.set_field_text(input, "abc".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.set_field_text(area, "a\nb\nc".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.set_style_value(area, 0, 1, 80.0);
    u.layout(root, 200.0, 300.0);
    let first = u.node_box(input)[2];
    assert!(first > 1.0 && first < 200.0);
    assert_eq!(u.node_box(input)[3], 24.0);
    assert_eq!(u.node_box(area)[3], 72.0);
    u.set_field_text(input, "abcdef".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.set_field_text(area, "a".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.layout(root, 200.0, 300.0);
    assert!(u.node_box(input)[2] > first);
    assert_eq!(u.node_box(area)[3], 24.0);
    u.set_field_text(area, Vec::<u16>::new()).unwrap();
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(area)[3], 24.0);
    // Lines break between words, as they are painted: three lines, though the characters would fit in two (13-15).
    u.set_field_text(area, "aaaaaa bbbbbb cccccc".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.set_style_value(area, 0, 1, 96.0);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(area)[3], 72.0);
    u.set_field_text(area, "abcdefghijklmnop".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.set_style_value(area, 0, 1, 20.0);
    u.layout(root, 200.0, 300.0);
    assert!(u.node_box(area)[3] > 72.0);
    u.set_style_value(area, 0, 0, 0.0); // Remove explicit width; max-width still wraps.
    u.set_style_value(area, 11, 1, 20.0);
    u.set_style_value(input, 10, 1, 80.0);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(area)[2], 20.0);
    assert!(u.node_box(area)[3] > 72.0);
    assert_eq!(u.node_box(input)[2], 80.0);
    u.set_style_value(area, 13, 1, 48.0);
    u.layout(root, 200.0, 300.0);
    assert_eq!(u.node_box(area)[3], 48.0);
    assert!(u.extent(area)[1] > 48.0);
    assert!(u.set_field_text(0, Vec::<u16>::new()).is_err());
    assert!(u.set_field_text(root, Vec::<u16>::new()).is_err());
}
#[test]
fn content_sized_field_places_its_painted_value_inside_the_field_box() {
    let mut u = Ui::default();
    let field = StyleProps { mask3: M_FIELDSIZING, field_sizing: 1, ..StyleProps::default() };
    let padded = StyleProps { mask: B_PADL | B_PADT, pad_l: 4.0, pad_t: 2.0, ..field.clone() };
    u.register_styles(&capability_table(&[(0, 0, field), (0, 0, padded)])).unwrap();
    let root = u.create_element(1);
    let input = u.create_element(7);
    let text = u.create_text("abc".encode_utf16().collect::<Vec<_>>());
    u.insert(root, input, 0);
    u.insert(input, text, 0);
    u.set_style(input, 2);
    u.set_field_text(input, "abc".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.layout(root, 200.0, 300.0);
    let [_, _, w, h] = u.node_box(input);
    assert_eq!(h, 26.0);
    // The painted child sits at the content box and the field box tracks the field text, not the child.
    let child = u.node_box(text);
    assert_eq!([child[0], child[1]], [4.0, 2.0]);
    assert!((child[2] + 4.0 - w).abs() < 0.5, "{child:?} in {w}");
    u.set_field_text(input, "abcdef".encode_utf16().collect::<Vec<_>>()).unwrap();
    u.layout(root, 200.0, 300.0);
    assert!(u.node_box(input)[2] > w);
}
#[test]
fn anchor_rejects_invalid_handles_spacing_and_cycles() {
    let mut u = Ui::default();
    let a = u.create_element(1); let b = u.create_element(1);
    assert!(u.set_anchor(0, Anchor::default()).is_err());
    assert!(u.set_anchor(a, Anchor { handle: a as u64, ..Anchor::default() }).is_err());
    u.set_anchor(a, Anchor { handle: b as u64, ..Anchor::default() }).unwrap();
    assert!(u.set_anchor(b, Anchor { handle: a as u64, ..Anchor::default() }).is_err());
    assert!(u.set_anchor(a, Anchor { gap: f32::NAN, ..Anchor::default() }).is_err());
    assert!(u.set_anchor(a, Anchor { placement: 12, ..Anchor::default() }).is_err());
}

#[test]
fn multiline_text_layout_handles_lf_blank_lines_crlf_and_nowrap() {
    let mut u = Ui::default();
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();

    // Single \n, consecutive \n\n (blank line), \r\n, and trailing \n.
        let lf = utf16("hello\nworld");
    let mut r = u.text_lines(&lf, 200.0, 16.0, 400.0);
    assert_eq!(r[0], 2.0);
    assert_eq!(r[1], u.run_width(&utf16("hello"), 0, 5, 16.0, 400.0));

    let blank = utf16("a\n\nb");
    r = u.text_lines(&blank, 200.0, 16.0, 400.0);
    assert_eq!(r[0], 3.0);

    let crlf = utf16("a\r\nb\r\nc");
    r = u.text_lines(&crlf, 200.0, 16.0, 400.0);
    assert_eq!(r[0], 3.0);
    assert_eq!(r[1], u.run_width(&utf16("a"), 0, 1, 16.0, 400.0));

    let trailing = utf16("a\n");
    r = u.text_lines(&trailing, 200.0, 16.0, 400.0);
    assert_eq!(r[0], 2.0);

    let only_nl = utf16("\n");
    r = u.text_lines(&only_nl, 200.0, 16.0, 400.0);
    assert_eq!(r, [2.0, 0.0]);

    // Soft wrap inside a paragraph followed by an explicit newline.
    let mixed = utf16("aaaa bbbb\ncc");
    // Default measure_hook is None -> 0.6 * 16 = 9.6 per unit; 4 units = 38.4, 9 units = 86.4.
    r = u.text_lines(&mixed, 50.0, 16.0, 400.0);
    assert_eq!(r[0], 3.0);

    // min-content width treats newlines as break opportunities, never as word characters.
    assert_eq!(
        u.text_min_content(&utf16("abc\ndef"), 16.0, 400.0),
        u.run_width(&utf16("abc"), 0, 3, 16.0, 400.0)
    );

    // nowrap (fk >= NOWRAP_KEY) stays on a single line.
    r = u.text_lines(&lf, 200.0, 16.0, (NOWRAP_KEY + 400) as f64);
    assert_eq!(r[0], 1.0);

    // Auto-width (requested_w = NaN) multiline text still measures all explicit lines.
    let root = u.create_element(1);
    let area = u.create_element(K_TEXTAREA as i32);
    let text = u.create_text(utf16("line1\n\nline3"));
    u.insert(root, area, 0);
    u.insert(area, text, 0);
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(text)[3], 72.0);
    assert_eq!(u.node_box(area)[3], 72.0);
}
#[test]
fn text_align_is_inherited_in_the_font_key_and_offsets_each_line() {
    // text-align is in bits 13–14 of the font key and must not be taken for nowrap.
    let center = (400 + (1 << ALIGN_SHIFT)) as f64;
    assert!(!fk_nowrap(center) && fk_nowrap((NOWRAP_KEY + 400 + (2 << ALIGN_SHIFT)) as f64));
    assert_eq!((fk_align(400.0), fk_align(center), fk_align((400 + (2 << ALIGN_SHIFT)) as f64)), (0, 1, 2));
    assert_eq!(align_offset(center, 100.0, 40.0), 30.0);
    assert_eq!(align_offset((2 << ALIGN_SHIFT) as f64, 100.0, 40.0), 60.0);
    assert_eq!(align_offset(400.0, 100.0, 40.0), 0.0);
    // A line that does not fit aligns to the start; no offset without a width (NaN).
    assert_eq!(align_offset(center, 30.0, 40.0), 0.0);
    assert_eq!(align_offset(center, f64::NAN, 40.0), 0.0);
    let mut u = Ui::default();
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
    let r = u.text_lines(&utf16("aaaa bbbb"), 50.0, 16.0, center);
    assert_eq!(r[0], 2.0, "a centred paragraph still wraps");
    // textAlign on an ancestor enters the text node's font key (inherited like weight).
    let props = StyleProps { mask4: T_TEXTALIGN, text_align: 2, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, props)])).unwrap();
    let root = u.create_element(1);
    let mid = u.create_element(1);
    let text = u.create_text(utf16("hi"));
    u.set_style(root, 1);
    u.insert(root, mid, 0);
    u.insert(mid, text, 0);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_align(u.font_key(text)[2]), 2);
    // Changing style relays out and the font key follows.
    u.set_style(root, 0);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_align(u.font_key(text)[2]), 0);
}
#[test]
fn letter_spacing_is_inherited_in_the_font_key_and_widens_runs() {
    // letter-spacing is two's complement thousandths of an em in bits 21–30 of the font key; all 0 is 0 and it does not interfere with other bits.
    for em in [0.0, 0.1, -0.05, 0.025, -0.025, 0.5] {
        let fk = (tracking_key(em) + 700 + NOWRAP_KEY as u64 + (2 << ALIGN_SHIFT) as u64 + ((WB_KEEP_ALL as u64) << WBREAK_SHIFT)) as f64;
        assert!((fk_tracking(fk) - em.clamp(-0.512, 0.511)).abs() < 1e-9, "{em}");
        assert_eq!((fk_weight(fk), fk_nowrap(fk), fk_align(fk), fk_wbreak(fk)), (700, true, 2, WB_KEEP_ALL), "{em}");
    }
    assert_eq!(fk_tracking(400.0), 0.0);
    let mut u = Ui::default();
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
    // Without a measure hook each UTF-16 unit is 9.6; 0.1 × 16 = 1.6 is added after each code point, once for a surrogate pair.
    let wide = tracking_key(0.1) as f64;
    let t = utf16("ab\u{1F600}");
    assert!((u.run_width(&t, 0, 4, 16.0, 0.0) - 4.0 * 9.6).abs() < 1e-9);
    assert!((u.run_width(&t, 0, 4, 16.0, wide) - (4.0 * 9.6 + 3.0 * 1.6)).abs() < 1e-9);
    // Tracking can push a word to the next line.
    let mut r = u.text_lines(&utf16("aaaa bbbb"), 90.0, 16.0, 0.0);
    assert_eq!(r[0], 1.0);
    r = u.text_lines(&utf16("aaaa bbbb"), 90.0, 16.0, wide);
    assert_eq!(r[0], 2.0);
    // letterSpacing on an ancestor enters the text node's font key; a child may override.
    let widest = StyleProps { mask4: T_LETTERSPACING, letter_spacing: 0.1, ..StyleProps::default() };
    let normal = StyleProps { mask4: T_LETTERSPACING, letter_spacing: 0.0, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, widest), (0, 0, normal)])).unwrap();
    let root = u.create_element(1);
    let mid = u.create_element(1);
    let text = u.create_text(utf16("hi"));
    u.set_style(root, 1);
    u.insert(root, mid, 0);
    u.insert(mid, text, 0);
    u.layout(root, 200.0, 100.0);
    assert!((fk_tracking(u.font_key(text)[2]) - 0.1).abs() < 1e-9);
    u.set_style(mid, 2);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_tracking(u.font_key(text)[2]), 0.0);
}
#[test]
fn italic_and_decorations_ride_the_font_key_and_propagate_like_css() {
    // italic is bit 31, decorations bits 32–34, not interfering with other bits; the face key is weight | ITALIC_FACE.
    let all = (tracking_key(-0.05) + 700 + NOWRAP_KEY as u64 + (2 << ALIGN_SHIFT) as u64 + (1 << ITALIC_SHIFT) + (5 << DECOR_SHIFT)) as f64;
    assert_eq!((fk_weight(all), fk_nowrap(all), fk_align(all), fk_italic(all), fk_decor(all)), (700, true, 2, true, DECOR_UNDERLINE | DECOR_OVERLINE));
    assert!((fk_tracking(all) + 0.05).abs() < 1e-9);
    assert_eq!(fk_face(all), 700 | ITALIC_FACE);
    assert_eq!((fk_italic(400.0), fk_decor(400.0), fk_face(400.0)), (false, 0, 400));
    // Synthetic italic does not change advances (embedded font measurement looks at weight only).
    assert_eq!(crate::ui::text::advance(97, 16.0, 400 | ITALIC_FACE), crate::ui::text::advance(97, 16.0, 400));
    let mut u = Ui::default();
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
    let italic = StyleProps { mask4: T_FONTSTYLE, font_style: 1, ..StyleProps::default() };
    let upright = StyleProps { mask4: T_FONTSTYLE, font_style: 0, ..StyleProps::default() };
    let underline = StyleProps { mask4: T_TEXTDECORATION | T_FONTSTYLE, text_decoration: 1, font_style: 1, ..StyleProps::default() };
    let none = StyleProps { mask4: T_TEXTDECORATION, text_decoration: 0, ..StyleProps::default() };
    let through = StyleProps { mask4: T_TEXTDECORATION, text_decoration: 2, ..StyleProps::default() };
    let absolute = StyleProps { mask2: C_POSITION, position: POS_ABSOLUTE as u8, ..StyleProps::default() };
    // Style ids: 1 italic, 2 upright, 3 underline + italic, 4 no-underline, 5 line-through, 6 absolute
    u.register_styles(&capability_table(&[(0, 0, italic), (0, 0, upright), (0, 0, underline), (0, 0, none), (0, 0, through), (0, 0, absolute)])).unwrap();
    let root = u.create_element(1);
    let mid = u.create_element(1);
    let text = u.create_text(utf16("hi"));
    u.insert(root, mid, 0);
    u.insert(mid, text, 0);
    u.set_style(root, 3);
    u.layout(root, 200.0, 100.0);
    let fk = u.font_key(text)[2];
    assert_eq!((fk_italic(fk), fk_decor(fk)), (true, DECOR_UNDERLINE), "both inherit / propagate from the root");
    // A descendant's not-italic replaces italic; no-underline cannot remove an ancestor's underline, line-through stacks on it.
    u.set_style(mid, 2);
    u.layout(root, 200.0, 100.0);
    assert_eq!((fk_italic(u.font_key(text)[2]), fk_decor(u.font_key(text)[2])), (false, DECOR_UNDERLINE));
    u.set_style(mid, 4);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_decor(u.font_key(text)[2]), DECOR_UNDERLINE, "no-underline cannot cancel a propagated decoration");
    u.set_style(mid, 5);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_decor(u.font_key(text)[2]), DECOR_UNDERLINE | DECOR_LINE_THROUGH);
    // An absolutely positioned node does not inherit decorations (italic still inherits).
    u.set_style(mid, 6);
    u.layout(root, 200.0, 100.0);
    assert_eq!((fk_italic(u.font_key(text)[2]), fk_decor(u.font_key(text)[2])), (true, 0));
}
#[test]
fn font_variant_numeric_reaches_the_platform_font_request() {
    // font-variant-numeric is bits 35–37 of the font key, inherited as in CSS; bits 13–15 of the face key, by which platform fonts pick OpenType features.
    let fk = (700 + (1u64 << ITALIC_SHIFT) + (1 << DECOR_SHIFT) + (5u64 << NUMERIC_SHIFT)) as f64;
    assert_eq!((fk_weight(fk), fk_italic(fk), fk_decor(fk), fk_numeric(fk)), (700, true, DECOR_UNDERLINE, 5));
    assert_eq!(fk_face(fk), 700 | ITALIC_FACE | 5 << NUMERIC_FACE_SHIFT);
    // Embedded fonts have no such features: advances depend on weight only.
    assert_eq!(crate::ui::text::advance(49, 16.0, 400 | 1 << NUMERIC_FACE_SHIFT), crate::ui::text::advance(49, 16.0, 400));
    // Fake platform font: record font requests; digits of tabular (1) are 6 wide, others 5.
    use crate::ui::platform_text::{Backend, Shaped, SharedText};
    struct Fake(Rc<RefCell<Vec<u32>>>);
    impl Backend for Fake {
        fn font(&mut self, face: u32) -> u32 {
            self.0.borrow_mut().push(face);
            face
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> {
            None
        }
        fn shape(&mut self, font: u32, _: f64, units: &[u16]) -> Shaped {
            let a = if font >> NUMERIC_FACE_SHIFT & 7 == 1 { 6.0 } else { 5.0 };
            Shaped { width: units.len() as f64 * a, advances: vec![a as f32; units.len()], glyphs: vec![1; units.len()], faces: vec![1; units.len()] }
        }
    }
    let requests = Rc::new(RefCell::new(vec![]));
    let mut u = Ui::default();
    u.set_measure(Some(Box::new(SharedText::alone(Fake(requests.clone())))));
    let tabular = StyleProps { mask4: T_FONTVARIANTNUMERIC, font_variant_numeric: 1, ..StyleProps::default() };
    let normal = StyleProps { mask4: T_FONTVARIANTNUMERIC, font_variant_numeric: 0, ..StyleProps::default() };
    let italic = StyleProps { mask4: T_FONTSTYLE, font_style: 1, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, tabular), (0, 0, normal), (0, 0, italic)])).unwrap();
    let root = u.create_element(1);
    let mid = u.create_element(1);
    let text = u.create_text("1234567890".encode_utf16().collect::<Vec<_>>());
    u.insert(root, mid, 0);
    u.insert(mid, text, 0);
    u.set_style(root, 1);
    u.layout(root, 200.0, 100.0);
    // The text node's box is stretched to the container width: measure directly by its font key (the same measure hook as layout).
    let digits: Vec<u16> = "1234567890".encode_utf16().collect();
    let width = |u: &mut Ui| {
        let [fs, _, fk] = u.font_key(text);
        u.run_width(&digits, 0, 10, fs, fk)
    };
    assert_eq!(fk_numeric(u.font_key(text)[2]), 1, "inherited from the root");
    assert_eq!(width(&mut u), 60.0, "the tabular face measures the digits");
    assert!(requests.borrow().contains(&(400 | 1 << NUMERIC_FACE_SHIFT)), "{:?}", requests.borrow());
    // A descendant's normal-nums restores the default face; italic and numeric features both enter the face key.
    u.set_style(mid, 2);
    u.layout(root, 200.0, 100.0);
    assert_eq!((fk_numeric(u.font_key(text)[2]), width(&mut u)), (0, 50.0));
    u.set_style(mid, 3);
    u.layout(root, 200.0, 100.0);
    assert_eq!(width(&mut u), 60.0);
    assert!(requests.borrow().contains(&(400 | ITALIC_FACE | 1 << NUMERIC_FACE_SHIFT)), "{:?}", requests.borrow());
}
#[test]
fn font_family_mono_reaches_measurement_and_the_platform_font_request() {
    // font-family is bits 38–39 of the font key, inherited as in CSS; MONO_FACE of the face key selects embedded lith-mono (each glyph 1229/2048 em) or the system monospace font.
    let fk = (700 + (1u64 << ITALIC_SHIFT) + (3u64 << NUMERIC_SHIFT) + ((FAMILY_MONO as u64) << FAMILY_SHIFT)) as f64;
    assert_eq!((fk_weight(fk), fk_italic(fk), fk_numeric(fk), fk_family(fk)), (700, true, 3, FAMILY_MONO));
    assert_eq!(fk_face(fk), 700 | ITALIC_FACE | 3 << NUMERIC_FACE_SHIFT | MONO_FACE);
    let cell = 16.0 * 1229.0 / 2048.0;
    let adv = |c: char, w: u32| crate::ui::text::advance(c as u32, 16.0, w);
    assert_eq!((adv('i', 400 | MONO_FACE), adv('M', 400 | MONO_FACE)), (cell, cell));
    assert!(adv('i', 400) < adv('M', 400), "lith-sans is proportional");
    let units: Vec<u16> = "il1 WMw".encode_utf16().collect();
    assert_eq!(crate::ui::text::width_face(crate::text_resources::FACE_MONO, &units, 16.0, 400.0), 7.0 * cell);
    assert_eq!(crate::ui::text::width(&units, 16.0, 400.0), crate::ui::text::width_face(crate::text_resources::FACE_SANS, &units, 16.0, 400.0));
    // Fake platform font: record font requests; monospace glyphs are 7 wide, others 5.
    use crate::ui::platform_text::{Backend, Shaped, SharedText};
    struct Fake(Rc<RefCell<Vec<u32>>>);
    impl Backend for Fake {
        fn font(&mut self, face: u32) -> u32 {
            self.0.borrow_mut().push(face);
            face
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> {
            None
        }
        fn shape(&mut self, font: u32, _: f64, units: &[u16]) -> Shaped {
            let a = if font & MONO_FACE != 0 { 7.0 } else { 5.0 };
            Shaped { width: units.len() as f64 * a, advances: vec![a as f32; units.len()], glyphs: vec![1; units.len()], faces: vec![1; units.len()] }
        }
    }
    let requests = Rc::new(RefCell::new(vec![]));
    let mut u = Ui::default();
    u.set_measure(Some(Box::new(SharedText::alone(Fake(requests.clone())))));
    let mono = StyleProps { mask4: T_FONTFAMILY, font_family: 1, ..StyleProps::default() };
    let sans = StyleProps { mask4: T_FONTFAMILY, font_family: 0, ..StyleProps::default() };
    let bold = StyleProps { mask: B_WEIGHT, weight: 700, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, mono), (0, 0, sans), (0, 0, bold)])).unwrap();
    let root = u.create_element(1);
    let mid = u.create_element(1);
    let text = u.create_text(units.clone());
    u.insert(root, mid, 0);
    u.insert(mid, text, 0);
    u.set_style(root, 1);
    u.layout(root, 200.0, 100.0);
    let width = |u: &mut Ui| {
        let [fs, _, fk] = u.font_key(text);
        u.run_width(&units, 0, 7, fs, fk)
    };
    assert_eq!(fk_family(u.font_key(text)[2]), FAMILY_MONO, "inherited from the root");
    assert_eq!(width(&mut u), 49.0, "the mono face measures the text");
    assert!(requests.borrow().contains(&(400 | MONO_FACE)), "{:?}", requests.borrow());
    // A descendant's font-sans restores the default face; weight and monospace both enter the face key.
    u.set_style(mid, 2);
    u.layout(root, 200.0, 100.0);
    assert_eq!((fk_family(u.font_key(text)[2]), width(&mut u)), (0, 35.0));
    u.set_style(mid, 3);
    u.layout(root, 200.0, 100.0);
    assert_eq!(width(&mut u), 49.0);
    assert!(requests.borrow().contains(&(700 | MONO_FACE)), "{:?}", requests.borrow());
}
#[test]
fn theme_font_families_widen_the_font_key_and_reach_the_platform_font_request() {
    // Family ids 0..63 (other theme fonts from 2): low 2 bits in font key bits 38–39, high 4 bits in 48–51 (line-clamp at 40–47 is unaffected);
    // bits 16–21 in the face key (family 1 is MONO_FACE).
    for family in [0, 1, 2, 3, 4, 5, 17, 63] {
        let fk = (400 + (200u64 << CLAMP_SHIFT) + family_key(family)) as f64;
        assert_eq!((fk_family(fk), fk_clamp(fk), fk_weight(fk)), (family, 200, 400), "family {family}");
        assert_eq!(face_family(fk_face(fk)), family);
        assert!(fk < (1u64 << 53) as f64, "exact in an f64");
    }
    assert_eq!(fk_family((family_key(99)) as f64), FAMILIES - 1, "clamped");
    // Reference renderer (embedded fonts): only family 1 is lith-mono; app families are measured as lith-sans.
    assert_eq!(crate::ui::text::face_of(400 | 5 << FAMILY_FACE_SHIFT), crate::text_resources::FACE_SANS);
    assert_eq!(crate::ui::text::face_of(400 | 3 << FAMILY_FACE_SHIFT), crate::text_resources::FACE_SANS, "family 3 has the MONO_FACE bit set but is not mono");
    assert_eq!(crate::ui::text::face_of(400 | MONO_FACE), crate::text_resources::FACE_MONO);
    // fontFamily = 5 of a style record inherits to text, and the platform font request carries the family id.
    use crate::ui::platform_text::{Backend, Shaped, SharedText};
    struct Fake(Rc<RefCell<Vec<u32>>>);
    impl Backend for Fake {
        fn font(&mut self, face: u32) -> u32 {
            self.0.borrow_mut().push(face);
            1
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> {
            None
        }
        fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
            Shaped { width: units.len() as f64 * 5.0, advances: vec![5.0; units.len()], glyphs: vec![1; units.len()], faces: vec![1; units.len()] }
        }
    }
    let requests = Rc::new(RefCell::new(vec![]));
    let mut u = Ui::default();
    u.set_measure(Some(Box::new(SharedText::alone(Fake(requests.clone())))));
    let brand = StyleProps { mask4: T_FONTFAMILY | T_FONTSTYLE, font_family: 5, font_style: 1, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, brand)])).unwrap();
    let units: Vec<u16> = "abc".encode_utf16().collect();
    let root = u.create_element(1);
    let text = u.create_text(units.clone());
    u.insert(root, text, 0);
    u.set_style(root, 1);
    u.layout(root, 200.0, 100.0);
    assert_eq!(fk_family(u.font_key(text)[2]), 5, "inherited");
    let [fs, _, fk] = u.font_key(text);
    assert_eq!(u.run_width(&units, 0, 3, fs, fk), 15.0);
    assert!(requests.borrow().contains(&(400 | ITALIC_FACE | 5 << FAMILY_FACE_SHIFT)), "{:?}", requests.borrow());
}
/// Line breaking result: [start, end) per line (without a measure hook each UTF-16 unit is 0.6 × 16 = 9.6 wide)
fn wrap_lines(u: &mut Ui, s: &str, w: f64, fk: u32) -> Vec<String> {
    let t: Vec<u16> = s.encode_utf16().collect();
    let t = display_text(&t, fk as f64).into_owned();
    let mut out = vec![];
    let mut start = 0;
    loop {
        let line = u.next_line(&t, start, w, 16.0, fk as f64);
        out.push(String::from_utf16_lossy(&t[start as usize..line.end as usize]));
        start = line.next;
        if start as usize >= t.len() {
            break;
        }
    }
    out
}
#[test]
fn white_space_overflow_wrap_and_word_break_modes() {
    // Advance 9.6: width 50 holds 5 units.
    let mut u = Ui::default();
    let pre = 400 + (PRE_PRE << PRE_SHIFT);
    let pre_wrap = 400 + (PRE_WRAP << PRE_SHIFT);
    let pre_line = 400 + (PRE_LINE << PRE_SHIFT);
    let break_word = 400 + (OW_BREAK_WORD << OWRAP_SHIFT);
    let anywhere = 400 + (OW_ANYWHERE << OWRAP_SHIFT);
    let break_all = 400 + (WB_BREAK_ALL << WBREAK_SHIFT);
    let keep_all = 400 + (WB_KEEP_ALL << WBREAK_SHIFT);
    // Fields do not interfere.
    let all = (NOWRAP_KEY + 700 + (2 << ALIGN_SHIFT) + (PRE_LINE << PRE_SHIFT) + (OW_ANYWHERE << OWRAP_SHIFT) + (WB_KEEP_ALL << WBREAK_SHIFT)) as f64;
    assert_eq!((all as u32 & 4095, fk_nowrap(all), fk_align(all), fk_pre(all), fk_owrap(all), fk_wbreak(all)), (700, true, 2, PRE_LINE, OW_ANYWHERE, WB_KEEP_ALL));
    // pre: break only at newlines, spaces kept
    assert_eq!(wrap_lines(&mut u, "a  b c d e\n  f", 50.0, pre), ["a  b c d e", "  f"]);
    // pre-wrap: soft wrap, spaces kept, newlines kept
    assert_eq!(wrap_lines(&mut u, "ab cd ef\n  x", 50.0, pre_wrap), ["ab cd", "ef", "  x"]);
    // pre-line: collapse spaces, drop spaces around newlines
    assert_eq!(&*display_text(&"a    b  \n   c\td".encode_utf16().collect::<Vec<_>>(), pre_line as f64), &*"a b\nc d".encode_utf16().collect::<Vec<_>>());
    assert_eq!(wrap_lines(&mut u, "a    b  \n   c  d", 50.0, pre_line), ["a b", "c d"]);
    // normal: a long word that does not fit gets its own line (overflow); break-word / anywhere: cut by code point
    assert_eq!(wrap_lines(&mut u, "ab abcdefgh", 50.0, 400), ["ab", "abcdefgh"]);
    assert_eq!(wrap_lines(&mut u, "ab abcdefgh", 50.0, break_word), ["ab", "abcde", "fgh"]);
    assert_eq!(wrap_lines(&mut u, "ab abcdefgh", 50.0, anywhere), ["ab", "abcde", "fgh"]);
    // break-word still puts at least one code point (when narrower than one character)
    assert_eq!(wrap_lines(&mut u, "abc", 5.0, break_word), ["a", "b", "c"]);
    // break-all: break between any code points, so the first line fills up
    assert_eq!(wrap_lines(&mut u, "ab abcdefgh", 50.0, break_all), ["ab ab", "cdefg", "h"]);
    // keep-all: no break between CJK (only at spaces); normal CJK can break
    assert_eq!(wrap_lines(&mut u, "你好世界你好", 30.0, keep_all), ["你好世界你好"]);
    assert!(wrap_lines(&mut u, "你好世界你好", 30.0, 400).len() > 1);
    // normal: also after a tab, a zero-width space and a hyphen inside a word, and between emoji (13-16)
    let breaks = [
        ("abc\tde", 400 + (PRE_WRAP << PRE_SHIFT), ["abc\t", "de"]),
        ("abcd\u{200b}efgh", 400, ["abcd\u{200b}", "efgh"]),
        ("abcd-efgh", 400, ["abcd-", "efgh"]),
        ("abc 1234-5678", 400, ["abc", "1234-5678"]),
        ("ab -cdef", 400, ["ab", "-cdef"]),
        ("😀😀😀😀", 400, ["😀😀", "😀😀"]),
        // keep-all joins letters only: punctuation still ends a line (13-33)
        ("你好，世界你", keep_all, ["你好，", "世界你"]),
    ];
    for (text, fk, lines) in breaks {
        assert_eq!(wrap_lines(&mut u, text, 50.0, fk), lines, "{text:?}");
    }
    // break-all does not split surrogate pairs and combining marks
    let t: Vec<u16> = "a\u{301}𠀀b".encode_utf16().collect();
    assert_eq!(u.seg_end_fk(&t, 0, t.len() as u32, break_all as f64), 2);
    assert_eq!(u.seg_end_fk(&t, 2, t.len() as u32, break_all as f64), 4);
    // min-content: anywhere and break-all go down to single code points; break-word unchanged (CSS Text 3); pre is the longest line
    let word: Vec<u16> = "abcd efghij".encode_utf16().collect();
    let one = u.run_width(&word, 0, 1, 16.0, 400.0);
    assert_eq!(u.text_min_content(&word, 16.0, 400.0), 6.0 * one);
    assert_eq!(u.text_min_content(&word, 16.0, break_word as f64), 6.0 * one);
    assert_eq!(u.text_min_content(&word, 16.0, anywhere as f64), one);
    assert_eq!(u.text_min_content(&word, 16.0, break_all as f64), one);
    let lines: Vec<u16> = "ab cd\nefghijk l".encode_utf16().collect();
    assert_eq!(u.text_min_content(&lines, 16.0, pre as f64), 9.0 * one);
}
#[test]
fn normal_and_nowrap_collapse_white_space_but_fields_keep_it() {
    // CSS white-space: normal / nowrap collapses white space: newlines and tabs count as spaces, runs of spaces become one; pre / pre-wrap keep it.
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
    let shown = |s: &str, fk: u32| String::from_utf16_lossy(&display_text(&utf16(s), fk as f64));
    let raw = "a    b\nc\r\nd\re\t\tf ";
    assert_eq!(shown(raw, 400), "a b c d e f ");
    assert_eq!(shown(raw, NOWRAP_KEY + 400), "a b c d e f ");
    assert_eq!(shown(raw, 400 + (PRE_PRE << PRE_SHIFT)), raw);
    assert_eq!(shown(raw, 400 + (PRE_WRAP << PRE_SHIFT)), raw);
    assert_eq!(shown(raw, 400 + (PRE_LINE << PRE_SHIFT)), "a b\nc\r\nd\re f ");
    // No copy when there is nothing to collapse.
    assert!(matches!(display_text(&utf16("a b"), 400.0), std::borrow::Cow::Borrowed(_)));
    // Text node measurement uses the collapsed text: under normal "a\nb" is one line.
    let mut u = Ui::default();
    let root = u.create_element(1);
    let text = u.create_text(utf16("a\n\nb"));
    u.insert(root, text, 0);
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(text)[3], 24.0);
    // Textarea text is user input: without whitespace set, spaces and newlines are kept as pre-wrap.
    let area = u.create_element(K_TEXTAREA as i32);
    let typed = u.create_text(utf16("x    y\nz"));
    u.insert(root, area, 0);
    u.insert(area, typed, 0);
    u.layout(root, 200.0, 200.0);
    assert_eq!(fk_pre(u.font_key(typed)[2]), PRE_WRAP);
    assert_eq!(u.node_box(typed)[3], 48.0);
    // A word longer than the line breaks in it, unless a class says otherwise.
    let narrow = |wrap: Option<u8>| {
        let mut u = Ui::default();
        let root = u.create_element(1);
        let area = u.create_element(K_TEXTAREA as i32);
        let word = u.create_text(utf16("abcdefghijklmnopqrstuvwxyz"));
        u.insert(root, area, 0);
        u.insert(area, word, 0);
        u.set_style_value(area, 0, 1, 60.0);
        if let Some(w) = wrap {
            u.register_styles(&capability_table(&[(0, 0, StyleProps { mask4: T_OVERFLOWWRAP, overflow_wrap: w, ..StyleProps::default() })])).unwrap();
            u.set_style(area, 1);
        }
        u.layout(root, 200.0, 200.0);
        u.node_box(word)[3]
    };
    assert!(narrow(None) > 24.0);
    assert_eq!(narrow(Some(0)), 24.0);
}
#[test]
fn single_side_borders_offset_content_size_the_box_and_bound_absolute_children() {
    // A side that is set beats the four-side border-* (`border border-t-0 border-l-8`), independent of order; content starts at each side's inner edge,
    // auto size adds each side, and the containing block of absolute positioning (padding box) follows each side.
    let sides = |s: StyleProps| StyleProps { mask: s.mask | B_BORDERW, border_w: 1.0, mask3: M_BORDERT | M_BORDERL, border_t: 0.0, border_l: 8.0, ..s };
    assert_eq!(crate::ui::style::border_sides(&sides(StyleProps::default())), [0.0, 1.0, 1.0, 8.0]);
    let sized = |w: f64, h: f64| StyleProps { mask: B_W | B_H, w_mode: 1, w, h_mode: 1, h, ..StyleProps::default() };
    let abs = |s: StyleProps, mask2: u32| StyleProps { mask2: C_POSITION | mask2, position: POS_ABSOLUTE as u8, inset_t_mode: 1, inset_r_mode: 1, inset_b_mode: 1, inset_l_mode: 1, ..s };
    let rows = [
        (0, 0, sides(StyleProps::default())),
        (0, 0, sized(20.0, 10.0)),
        (0, 0, StyleProps { mask2: C_POSITION, position: POS_RELATIVE as u8, ..sides(sized(100.0, 50.0)) }),
        (0, 0, abs(sized(10.0, 10.0), C_INSETT | C_INSETL)),
        (0, 0, abs(sized(10.0, 10.0), C_INSETR | C_INSETB)),
        (0, 0, StyleProps { mask: B_BORDERW, border_w: 1.0, ..StyleProps::default() }),
    ];
    let mut u = Ui::default();
    u.register_styles(&capability_table(&rows)).unwrap();
    let root = u.create_element(1);
    let make = |u: &mut Ui, parent: i64, style: i32| { let h = u.create_element(1); u.set_style(h, style); u.insert(parent, h, 0); h };
    let framed = make(&mut u, root, 1);
    let inner = make(&mut u, framed, 2);
    let stage = make(&mut u, root, 3);
    let top_left = make(&mut u, stage, 4);
    let bottom_right = make(&mut u, stage, 5);
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(inner)[..2], [8.0, 0.0], "content starts inside the left (8) and top (0) sides");
    assert_eq!(u.node_box(framed)[3], 11.0, "auto height = child 10 + top 0 + bottom 1");
    assert_eq!(u.node_box(top_left)[..2], [8.0, 0.0]);
    assert_eq!(u.node_box(bottom_right)[..2], [100.0 - 1.0 - 10.0, 50.0 - 1.0 - 10.0]);
    // Switch to a style with only the four-side border: all sides 1
    u.set_style(framed, 6);
    u.layout(root, 200.0, 200.0);
    assert_eq!((u.node_box(inner)[..2].to_vec(), u.node_box(framed)[3]), (vec![1.0, 1.0], 12.0));
}

fn sized(w: f64, h: f64) -> StyleProps {
    StyleProps { mask: B_W | B_H, w_mode: 1, w, h_mode: 1, h, ..StyleProps::default() }
}
/// `m*-auto` on the given sides ("tlbr" letters).
fn auto(mut s: StyleProps, sides: &str) -> StyleProps {
    for c in sides.chars() {
        match c {
            't' => { s.mask |= B_MART; s.mar_t_mode = MAR_AUTO as u8; }
            'r' => { s.mask |= B_MARR; s.mar_r_mode = MAR_AUTO as u8; }
            'b' => { s.mask |= B_MARB; s.mar_b_mode = MAR_AUTO as u8; }
            'l' => { s.mask |= B_MARL; s.mar_l_mode = MAR_AUTO as u8; }
            _ => unreachable!(),
        }
    }
    s
}
fn flex_box(col: bool, justify: u8) -> StyleProps {
    StyleProps { mask: B_DISPLAY | B_DIR | B_JUSTIFY | B_W | B_H, display: DISPLAY_FLEX as u8, dir: col as u8, justify, w_mode: 1, w: 300.0, h_mode: 1, h: 200.0, ..StyleProps::default() }
}
/// Lays out children with the StyleIds `kids` under a root with StyleId 1 (`rows[0]`) and returns their boxes.
fn auto_layout(rows: &[StyleProps], kids: &[i32]) -> Vec<[f64; 4]> {
    let mut u = Ui::default();
    u.register_styles(&capability_table(&rows.iter().map(|s| (0, 0, s.clone())).collect::<Vec<_>>())).unwrap();
    let root = u.create_element(1);
    u.set_style(root, 1);
    let hs: Vec<i64> = kids.iter().map(|&id| { let h = u.create_element(1); u.set_style(h, id); u.insert(root, h, 0); h }).collect();
    u.layout(root, 300.0, 200.0);
    hs.iter().map(|&h| u.node_box(h)).collect()
}
#[test]
fn auto_margins_take_flex_free_space_center_cross_axis_blocks_and_absolute_boxes() {
    // Row: ml-auto pushes the item and those after it to the end; justify-content (center here) is then ignored.
    let rows = [flex_box(false, 1), sized(50.0, 20.0), auto(sized(50.0, 20.0), "l")];
    assert_eq!(auto_layout(&rows, &[2, 3, 2]).iter().map(|b| b[0]).collect::<Vec<_>>(), [0.0, 200.0, 250.0]);
    // Several auto margins share the free space equally (mx-auto on one item, ml-auto on the next: 3 × 60).
    let rows = [flex_box(false, 0), auto(sized(60.0, 20.0), "lr"), auto(sized(60.0, 20.0), "l")];
    assert_eq!(auto_layout(&rows, &[2, 3]).iter().map(|b| b[0]).collect::<Vec<_>>(), [60.0, 240.0]);
    // Cross axis: my-auto centers, mt-auto alone goes to the end, mb-auto stays at the start; no stretching.
    let free_h = StyleProps { mask: B_W, w_mode: 1, w: 50.0, ..StyleProps::default() };
    let rows = [flex_box(false, 0), auto(sized(50.0, 20.0), "tb"), auto(sized(50.0, 20.0), "t"), auto(sized(50.0, 20.0), "b"), auto(free_h, "tb")];
    let b = auto_layout(&rows, &[2, 3, 4, 5]);
    assert_eq!(b.iter().map(|b| b[1]).collect::<Vec<_>>(), [90.0, 180.0, 0.0, 100.0]);
    assert_eq!(b[3][3], 0.0, "an auto cross margin disables stretch");
    // Column: mx-auto centers a fixed-width item; mt-auto pushes to the bottom.
    let rows = [flex_box(true, 0), auto(sized(80.0, 20.0), "lr"), auto(sized(80.0, 20.0), "t")];
    let b = auto_layout(&rows, &[2, 3]);
    assert_eq!([b[0][0], b[0][1], b[1][0], b[1][1]], [110.0, 0.0, 0.0, 180.0]);
    // Block container: mx-auto centers a fixed-width child; vertical auto margins are 0.
    let rows = [sized(300.0, 200.0), auto(sized(100.0, 20.0), "lrtb"), sized(100.0, 20.0)];
    let b = auto_layout(&rows, &[2, 3]);
    assert_eq!([b[0][0], b[0][1], b[1][0], b[1][1]], [100.0, 0.0, 0.0, 20.0]);
    // No free space: the auto margins are 0.
    let rows = [flex_box(false, 0), auto(sized(200.0, 20.0), "lr"), sized(200.0, 20.0)];
    assert_eq!(auto_layout(&rows, &[2, 3])[0][0], 0.0);
    // Absolute with both insets: m-auto centers (inset-0 m-auto size-20); ml-auto alone pushes to the right inset.
    let abs = |s: StyleProps| StyleProps {
        mask2: C_POSITION | C_INSETT | C_INSETR | C_INSETB | C_INSETL, position: POS_ABSOLUTE as u8,
        inset_t_mode: 1, inset_r_mode: 1, inset_b_mode: 1, inset_l_mode: 1, ..s
    };
    let rows = [StyleProps { mask2: C_POSITION, position: 1, ..sized(300.0, 200.0) }, abs(auto(sized(80.0, 80.0), "tlbr")), abs(auto(sized(80.0, 80.0), "l"))];
    let b = auto_layout(&rows, &[2, 3]);
    assert_eq!([b[0][0], b[0][1], b[1][0], b[1][1]], [110.0, 60.0, 220.0, 0.0]);
}
#[test]
fn items_baseline_aligns_first_baselines_in_a_row_sizes_the_line_and_falls_back_to_start_in_a_column() {
    // In a row flex, the first baselines of baseline items align (CSS Flexbox §8.3 / §9.4 step 8); the line is at least max above-baseline plus max below.
    // First baseline: inner top + font baseline when the first in-flow child is text, recursive for elements; synthesized from the margin box bottom otherwise. Column direction treats it as start.
    use crate::ui::text::baseline;
    let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
    let row = |col: bool| StyleProps { mask: B_DISPLAY | B_DIR | B_ALIGN, display: DISPLAY_FLEX as u8, dir: col as u8, align: ALIGN_BASELINE as u8, ..StyleProps::default() };
    let small = StyleProps { mask: B_FONT, font_size: 12.0, line_height: 16.0, ..StyleProps::default() };
    let big = StyleProps { mask: B_FONT | B_PADT, font_size: 32.0, line_height: 40.0, pad_t: 4.0, ..StyleProps::default() };
    let boxy = StyleProps { mask: B_W | B_H, w_mode: 1, w: 20.0, h_mode: 1, h: 10.0, ..StyleProps::default() };
    // self-baseline in an items-start row joins the baseline group; items-end is unaffected
    let start_row = StyleProps { align: ALIGN_START as u8, ..row(false) };
    let self_base = |s: StyleProps| StyleProps { mask2: C_SELF, align_self: (ALIGN_BASELINE + 1) as u8, ..s };
    let rows = [(0, 0, row(false)), (0, 0, small.clone()), (0, 0, big.clone()), (0, 0, boxy.clone()), (0, 0, row(true)), (0, 0, start_row),
        (0, 0, self_base(small.clone())), (0, 0, self_base(big.clone()))];
    let mut u = Ui::default();
    u.register_styles(&capability_table(&rows)).unwrap();
    let root = u.create_element(1);
    let make = |u: &mut Ui, parent: i64, style: i32, text: Option<&str>| {
        let h = u.create_element(1);
        u.set_style(h, style);
        u.insert(parent, h, 0);
        if let Some(t) = text { let n = u.create_text(utf16(t)); u.insert(h, n, 0); }
        h
    };
    let line = make(&mut u, root, 1, None);
    let a = make(&mut u, line, 2, Some("a"));
    let b = make(&mut u, line, 3, Some("B"));
    let c = make(&mut u, line, 4, None);
    let column = make(&mut u, root, 5, None);
    let ca = make(&mut u, column, 2, Some("a"));
    let mixed = make(&mut u, root, 6, None);
    let ma = make(&mut u, mixed, 7, Some("a"));
    let mb = make(&mut u, mixed, 8, Some("B"));
    let mc = make(&mut u, mixed, 4, None);
    u.layout(root, 300.0, 300.0);
    let (ba, bb, bc) = (baseline(12.0, 16.0), 4.0 + baseline(32.0, 40.0), 10.0);
    let top = ba.max(bb).max(bc);
    assert!(bb > ba && bb > bc, "the big text has the lowest baseline");
    let y = |u: &Ui, h: i64| u.node_box(h)[1];
    // Taffy writes boxes in 1/64 px layout units: the hand values hold to the nearest unit (class R).
    let lu = |v: f64| (v * 64.0).round() / 64.0;
    assert_eq!([y(&u, a), y(&u, b), y(&u, c)], [lu(top - ba), lu(top - bb), lu(top - bc)], "first baselines on one line");
    assert_eq!(u.node_box(line)[3], lu(top + (16.0 - ba).max(44.0 - bb).max(10.0 - bc)), "line = max above + max below");
    // column: baseline is start (x 0), no stretch
    assert_eq!(u.node_box(ca)[0], 0.0);
    // self-baseline items in an items-start row: the baseline group aligns among itself; the start item stays at the top
    assert_eq!([y(&u, ma), y(&u, mb), y(&u, mc)], [lu(bb - ba), 0.0, 0.0]);
    // switching the row to items-start puts every item at the top
    u.set_style(line, 6);
    u.layout(root, 300.0, 300.0);
    assert_eq!([y(&u, a), y(&u, b), y(&u, c)], [0.0, 0.0, 0.0]);
}
/// Adjacent text nodes form one inline run and break together; followers share the head's box and each draws only its own part
#[test]
fn adjacent_text_nodes_form_one_inline_paragraph() {
    let utf16 = |s: &str| -> Vec<u16> { s.encode_utf16().collect() };
    let mut u = Ui::default();
    let root = u.create_element(1);
    // a View: in a `Text` the element below would be an inline component of one paragraph, not a separator
    let p = u.create_element(1);
    u.insert(root, p, 0);
    let a = u.create_text(utf16("ab "));
    let b = u.create_text(utf16(" cd"));
    let c = u.create_text(utf16("ef"));
    for t in [a, b, c] {
        u.insert(p, t, 0);
    }
    // Advance 9.6: the line "ab cdef" is 7 units = 67.2
    u.layout(root, 200.0, 100.0);
    assert_eq!(u.node_box(p)[3], u.font_key(a)[1], "one line, not three stacked boxes");
    for t in [b, c] {
        assert_eq!(u.node_box(t), u.node_box(a), "followers share the head's box");
    }
    let (ia, ib, ic) = (u.need(a), u.need(b), u.need(c));
    let fk = u.font_key(a)[2];
    // Spaces collapse across nodes: the second node's leading space joins the first node's end.
    assert_eq!(u.inline_slice(ia, fk), (utf16("ab cdef"), 0, 3));
    assert_eq!(u.inline_slice(ib, fk), (utf16("ab cdef"), 3, 5));
    assert_eq!(u.inline_slice(ic, fk), (utf16("ab cdef"), 5, 7));
    // Break together: width 40 holds 4 units; "cdef" is a word across two nodes and moves to the second line.
    u.layout(root, 40.0, 100.0);
    assert_eq!(u.node_box(p)[3], 2.0 * u.font_key(a)[1]);
    assert_eq!(u.node_box(c), u.node_box(a));
    // A follower's text grows: the head is laid out again.
    u.set_text(c, utf16("ef gh"));
    u.layout(root, 40.0, 100.0);
    assert_eq!(u.node_box(p)[3], 3.0 * u.font_key(a)[1]);
    assert_ne!(u.dirty_flags(a) & D_TEXT, 0, "every piece of the paragraph repaints");
    // Insert an element in the middle: the run splits into two, each laid out.
    u.set_text(c, utf16("ef"));
    let sep = u.create_element(1);
    u.insert(p, sep, c);
    u.layout(root, 200.0, 100.0);
    assert!(!u.inline_follower(ic), "the text after the element starts its own paragraph");
    assert_eq!(u.inline_slice(ic, fk), (utf16("ef"), 0, 2));
    assert_eq!(u.node_box(p)[3], 2.0 * u.font_key(a)[1]);
    // Remove the element: the two runs merge back.
    u.remove(sep);
    u.layout(root, 200.0, 100.0);
    assert!(u.inline_follower(ic));
    assert_eq!(u.node_box(p)[3], u.font_key(a)[1]);
    assert_eq!(u.node_box(c), u.node_box(a));
    // Dirty bits of a single text node: insertion adds no D_TEXT; inserting next to existing text repaints both.
    u.clear_dirty();
    let other = u.create_element(1);
    u.insert(root, other, 0);
    let single = u.create_text(utf16("x"));
    u.insert(other, single, 0);
    assert_eq!(u.dirty_flags(single) & D_TEXT, 0);
    let next = u.create_text(utf16("y"));
    u.insert(other, next, 0);
    assert_ne!(u.dirty_flags(single) & D_TEXT, 0);
    assert_ne!(u.dirty_flags(next) & D_TEXT, 0);
}
#[test]
fn display_text_marks_follow_collapsed_spaces() {
    let utf16 = |s: &str| -> Vec<u16> { s.encode_utf16().collect() };
    // "a  " | "  b" → "a b": the second part starts at b
    let mut marks = [3, 6];
    assert_eq!(&*display_text_marks(&utf16("a    b"), 400.0, &mut marks), &*utf16("a b"));
    assert_eq!(marks, [2, 3]);
    // pre-line: spaces before a newline are removed, and boundaries falling there move back
    let mut marks = [2];
    let pre_line = (400 + (PRE_LINE << PRE_SHIFT)) as f64;
    assert_eq!(&*display_text_marks(&utf16("a \nb"), pre_line, &mut marks), &*utf16("a\nb"));
    assert_eq!(marks, [1]);
}

/// line-clamp is passed down with the font key; a descendant's line-clamp-none removes it; no effect under nowrap; changing class at run time relays out
#[test]
fn line_clamp_caps_the_line_count_through_the_font_key() {
    let mut u = Ui::default();
    let two = StyleProps { mask4: T_LINECLAMP, line_clamp: 2, ..StyleProps::default() };
    let none = StyleProps { mask4: T_LINECLAMP, line_clamp: 0, ..StyleProps::default() };
    let nowrap = StyleProps { mask2: C_WS, whitespace: 1, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, two), (0, 0, none), (0, 0, nowrap)])).unwrap();
    let root = u.create_element(1);
    let card = u.create_element(1);
    let label = u.create_element(2);
    // Advance 9.6: width 30 holds "aa" per line, 4 lines
    let text = u.create_text("aa bb cc dd".encode_utf16().collect::<Vec<_>>());
    u.insert(root, card, 0);
    u.insert(card, label, 0);
    u.insert(label, text, 0);
    u.set_style_value(card, 0, 1, 30.0);
    u.layout(root, 200.0, 200.0);
    let lh = u.font_key(text)[1];
    assert_eq!(u.node_box(label)[3], 4.0 * lh);
    u.set_style(card, 1);
    u.layout(root, 200.0, 200.0);
    assert_eq!(fk_clamp(u.font_key(text)[2]), 2, "inherited from the card");
    assert_eq!(u.node_box(label)[3], 2.0 * lh);
    u.set_style(label, 2);
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(label)[3], 4.0 * lh, "line-clamp-none on the text resets it");
    u.set_style(label, 3);
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(label)[3], lh, "nowrap: one line, the clamp does not apply");
    // Enough lines, no clamping: 2 lines of text, clamp 2
    u.set_style(label, 0);
    u.set_text(text, "aa bb".encode_utf16().collect::<Vec<_>>());
    u.layout(root, 200.0, 200.0);
    assert_eq!(u.node_box(label)[3], 2.0 * lh);
    // The trailing newline counts as a line (pre-line) and is clamped away
    let t: Vec<u16> = "aa\nbb\n".encode_utf16().collect();
    assert_eq!(u.text_lines(&t, 200.0, 16.0, (400 + (PRE_LINE << PRE_SHIFT)) as f64)[0], 3.0);
    assert_eq!(u.text_lines(&t, 200.0, 16.0, (400 + (PRE_LINE << PRE_SHIFT)) as f64 + (2u64 << CLAMP_SHIFT) as f64)[0], 2.0);
}
/// Extended style table whose styles have several records: (req, rank, props) each.
fn ranked_table(styles: &[&[(u32, f64, StyleProps)]]) -> Vec<f64> {
    let mut data = vec![-2.0, (styles.len() + 1) as f64, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0];
    data.extend(styles.iter().map(|s| s.len() as f64));
    for recs in styles {
        for (req, rank, props) in recs.iter() {
            data.extend([*req as f64, 0.0, *rank, 0.0, 0.0, 0.0, 0.0]);
            data.extend(props.fields());
        }
    }
    data
}
#[test]
fn single_corners_win_in_their_rank_and_a_later_rounded_resets_them() {
    // A corner that is set beats rounded-* of the same rank (order independent; merged into one record at compile time); rounded-* of a higher rank (focus:rounded-full)
    // is a later border-radius shorthand and beats corners set at lower rank; a corner set at higher rank beats it again. Corners in rem / dpx convert with font scale / screen scale.
    use crate::ui::style::{corner_radii, T_RADII};
    let rounded = |r: f64| StyleProps { mask: B_RADIUS, radius: r, ..StyleProps::default() };
    let corners = |bits: u32, v: f32, s: StyleProps| StyleProps { mask4: s.mask4 | bits, radius_tl: v, radius_tr: v, radius_br: v, radius_bl: v, ..s };
    let top_none = corners(T_RADIUSTL | T_RADIUSTR, 0.0, rounded(8.0));
    let mut rem_tl = corners(T_RADIUSTL, 8.0, StyleProps::default());
    rem_tl.corner_scale = 1;
    let mut dpx_br = corners(T_RADIUSBR, 1.0, StyleProps::default());
    dpx_br.corner_scale = 16 << 2;
    let mut u = Ui::default();
    u.register_styles(&ranked_table(&[
        &[(0, 0.0, top_none.clone()), (S_FOCUS, 1.0, rounded(9999.0))],
        &[(0, 0.0, rounded(6.0)), (S_FOCUS, 1.0, corners(T_RADIUSTL, 0.0, StyleProps::default()))],
        &[(0, 0.0, rem_tl), (0, 0.0, dpx_br)],
    ]))
    .unwrap();
    let root = u.create_element(1);
    let make = |u: &mut Ui, style: i32| {
        let h = u.create_element(1);
        u.set_style(h, style);
        u.insert(root, h, 0);
        h
    };
    let (a, b, c) = (make(&mut u, 1), make(&mut u, 2), make(&mut u, 3));
    assert_eq!(corner_radii(u.style(a)), [0.0, 0.0, 8.0, 8.0], "rounded-lg rounded-t-none");
    assert_eq!(corner_radii(u.style(b)), [6.0; 4]);
    u.set_state_bits(a, S_FOCUS, S_FOCUS);
    u.set_state_bits(b, S_FOCUS, S_FOCUS);
    assert_eq!(corner_radii(u.style(a)), [9999.0; 4], "focus:rounded-full resets the base corners");
    assert_eq!(u.style(a).mask4 & T_RADII, 0);
    assert_eq!(corner_radii(u.style(b)), [0.0, 6.0, 6.0, 6.0], "focus:rounded-tl-none refines the base rounded-md");
    u.set_state_bits(a, S_FOCUS, 0);
    assert_eq!(corner_radii(u.style(a)), [0.0, 0.0, 8.0, 8.0]);
    // rem corners times the font scale, dpx corners divided by the screen scale; unset corners are radius (0)
    assert_eq!(corner_radii(u.style(c)), [8.0, 0.0, 1.0, 0.0]);
    u.set_font_scale(2.0);
    u.set_screen_scale(2.0);
    assert_eq!(corner_radii(u.style(c)), [16.0, 0.0, 0.5, 0.0]);
    assert_eq!(u.style(c).corner_scale, 0, "the unit bits are consumed");
    u.set_font_scale(1.0);
    u.set_screen_scale(1.0);
    // Inline: borderRadius is a shorthand that beats class corners; an inline single corner (larger property number, applied later) beats it, also after borderRadius's value changes
    u.set_style_value(a, SV_BORDER_RADIUS, 1, 3.0);
    assert_eq!(corner_radii(u.style(a)), [3.0; 4]);
    u.set_style_value(a, SV_RADIUS_TL, 1, 10.0);
    assert_eq!(corner_radii(u.style(a)), [10.0, 3.0, 3.0, 3.0]);
    u.set_style_value(a, SV_BORDER_RADIUS, 1, 5.0);
    assert_eq!(corner_radii(u.style(a)), [10.0, 5.0, 5.0, 5.0]);
    u.set_style_value(a, SV_RADIUS_BR, 3, 0.25); // rem
    assert_eq!(corner_radii(u.style(a)), [10.0, 5.0, 4.0, 5.0]);
    u.set_style_value(a, SV_BORDER_RADIUS, 0, 0.0);
    assert_eq!(corner_radii(u.style(a)), [10.0, 0.0, 4.0, 8.0], "without the inline shorthand the class corners are back");
}
/// An image with both sizes keeps them (its ratio transfers only to an auto size); with one size the ratio gives the
/// other. Taffy 0.15.1's leaf layout took height = max(height, width / ratio): a 4:3 photo at w-24 h-16 came out 96 x 72
/// inside its 96 x 64 block. Both engines agree.
#[test]
fn image_with_both_sizes_ignores_its_ratio() {
    for verify in [false, true] {
        let mut u = Ui::default();
        u.taffy.verify = verify;
        let id = u.images.add(crate::image::Decoded { width: 4, height: 3, pixels: vec![0; 12] }).unwrap();
        let root = u.create_element(1);
        u.set_style_value(root, 27, 1, 1.0); // flex row
        let tile = u.create_element(1);
        u.insert(root, tile, 0);
        u.set_style_value(tile, 27, 1, 1.0);
        u.set_style_value(tile, 28, 1, 1.0); // flex-col
        u.set_style_value(tile, 29, 1, 2.0); // items-center
        let blk = u.create_element(1);
        u.insert(tile, blk, 0);
        let both = u.create_element(6);
        u.set_image(both, id, 2);
        u.insert(blk, both, 0);
        u.set_style_value(both, 0, 1, 96.0);
        u.set_style_value(both, 1, 1, 64.0);
        let one = u.create_element(6);
        u.set_image(one, id, 2);
        u.insert(blk, one, 0);
        u.set_style_value(one, 0, 1, 96.0);
        u.layout(root, 400.0, 300.0);
        assert_eq!(u.node_box(both), [0.0, 0.0, 96.0, 64.0], "verify={verify}");
        assert_eq!(u.node_box(one), [0.0, 64.0, 96.0, 72.0], "verify={verify}");
        assert_eq!(u.node_box(blk), [0.0, 0.0, 96.0, 136.0], "verify={verify}");
    }
}

/// CSS grid (NATIVE-GRID-1): `grid grid-cols-4 gap-1` lays a keypad out in four even columns, `col-span-2` takes two tracks plus the
/// gap between them, `col-span-full` takes the whole line range, `grid-rows-N` shares a definite height, and a grid nested in a flex row
/// is sized and baseline-aligned like any container.
#[test]
fn grid_lays_out_even_tracks_and_spans() {
    let mut u = Ui::default();
    u.taffy.verify = true;
    let grid = StyleProps { mask: B_DISPLAY, display: DISPLAY_GRID as u8, mask4: T_GRIDCOLS, grid_cols: 4, ..StyleProps::default() };
    let span2 = StyleProps { mask4: T_COLSPAN, col_span: 2.0, ..StyleProps::default() };
    let full = StyleProps { mask4: T_COLSPAN, col_span: -1.0, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, grid), (0, 0, span2), (0, 0, full)])).unwrap();
    // the layout root always fills the viewport: the grid is its child, so it keeps its content height
    let top = u.create_element(1);
    let root = u.create_element(1);
    u.insert(top, root, 0);
    u.set_style(root, 1);
    u.set_style_value(root, 0, 1, 200.0);
    u.set_style_value(root, 26, 1, 4.0); // column gap
    u.set_style_value(root, 25, 1, 4.0); // row gap
    let key = |u: &mut Ui, style: i32| {
        let k = u.create_element(1);
        u.set_style_value(k, 1, 1, 30.0);
        if style != 0 {
            u.set_style(k, style);
        }
        u.insert(root, k, 0);
        k
    };
    // row 1: wide (cols 1-2) + two keys; row 2: four keys; row 3: one key across the whole row
    let wide = key(&mut u, 2);
    let a = key(&mut u, 0);
    let b = key(&mut u, 0);
    let row2: Vec<i64> = (0..4).map(|_| key(&mut u, 0)).collect();
    let all = key(&mut u, 3);
    u.layout(top, 200.0, 400.0);
    // four columns of (200 - 3 * 4) / 4 = 47, 4 apart
    assert_eq!(u.node_box(wide), [0.0, 0.0, 98.0, 30.0]);
    assert_eq!(u.node_box(a), [102.0, 0.0, 47.0, 30.0]);
    assert_eq!(u.node_box(b), [153.0, 0.0, 47.0, 30.0]);
    for (n, k) in row2.iter().enumerate() {
        assert_eq!(u.node_box(*k), [51.0 * n as f64, 34.0, 47.0, 30.0], "key {n}");
    }
    assert_eq!(u.node_box(all), [0.0, 68.0, 200.0, 30.0]);
    // an incremental layout after a width change equals a fresh one (verify is on)
    u.set_style_value(root, 0, 1, 100.0);
    u.layout(top, 200.0, 400.0);
    // (100 - 3 * 4) / 4 = 22: `a` is in the third column
    assert_eq!(u.node_box(a)[0], 52.0);
    assert_eq!(u.node_box(a)[2], 22.0);
}

#[test]
fn grid_rows_share_a_definite_height() {
    let mut u = Ui::default();
    u.taffy.verify = true;
    let grid = StyleProps { mask: B_DISPLAY, display: DISPLAY_GRID as u8, mask4: T_GRIDCOLS | T_GRIDROWS, grid_cols: 2, grid_rows: 2, ..StyleProps::default() };
    u.register_styles(&capability_table(&[(0, 0, grid)])).unwrap();
    let top = u.create_element(1);
    let root = u.create_element(1);
    u.insert(top, root, 0);
    u.set_style(root, 1);
    u.set_style_value(root, 0, 1, 100.0);
    u.set_style_value(root, 1, 1, 60.0);
    let cells: Vec<i64> = (0..4).map(|_| u.create_element(1)).collect();
    for c in &cells {
        u.insert(root, *c, 0);
    }
    u.layout(top, 100.0, 200.0);
    assert_eq!(u.node_box(cells[0]), [0.0, 0.0, 50.0, 30.0]);
    assert_eq!(u.node_box(cells[3]), [50.0, 30.0, 50.0, 30.0]);
}

#[test]
fn wide_handles_round_trip_and_publication_preserves_later_mutations() {
    let mut ui = Ui::new();
    let first = ui.create_element(1);
    let mut h = first;
    for _ in 0..256 {
        ui.remove(h);
        h = ui.create_element(1);
    }
    assert_eq!(h, first + (1_i64 << 32));
    assert!(!ui.valid(first));
    assert!(ui.valid(h));
    ui.clear_dirty();
    let child = ui.create_element(1);
    ui.insert(h, child, 0);
    let mut producer = crate::ui::producer::Producer::new(h);
    let mut tx = crate::transport::Transaction::new();
    let (pending, _) = producer.prepare(&mut ui, None, &mut tx, false).unwrap();
    ui.set_style_value(child, 0, 1, 37.);
    let late = ui.create_element(1);
    pending.commit_baseline(&mut producer, &mut ui);
    assert_eq!(ui.dirty_flags(child) & D_NEW, 0);
    assert_ne!(ui.dirty_flags(late) & D_NEW, 0);
    assert!(ui.dirty().contains(&child));
    assert!(ui.dirty().contains(&late));
}

/// A transition-opacity exit keeps its full duration. Explicit duration + ease (mask3 == 0, ease <= 3) used to
/// take the packed `transition | ease << 8 | duration << 16` word, which wrapped every exit >= 65536 ms.
#[test]
fn transition_opacity_exit_keeps_durations_past_16_bits() {
    use crate::ui::scene::{Command, T_OPACITY};
    for (duration, ease) in [(300u32, 1u8), (65_535, 2), (65_536, 1), (70_000, 3), (200_000, 0)] {
        let props = StyleProps {
            mask: B_TRANSITION | B_DURATION | B_EASE,
            transition: T_OPACITY as u8,
            duration,
            ease,
            ..StyleProps::default()
        };
        let mut u = Ui::default();
        u.register_styles(&capability_table(&[(0, 0, props)])).unwrap();
        let root = u.create_element(1);
        let child = u.create_element(1);
        u.insert(root, child, 0);
        u.set_style(child, 1);
        assert_eq!((u.style(child).duration, u.style(child).mask3), (duration, 0));
        u.layout(root, 100.0, 100.0);
        let mut producer = crate::ui::producer::Producer::new(root);
        producer.generate(&mut u);
        u.remove(child);
        let frame = producer.generate(&mut u);
        let removes: Vec<_> = frame
            .commands
            .iter()
            .filter_map(|c| match c {
                Command::Remove { id, opacity, motion } if *id == child as u32 => Some((*opacity, motion.duration)),
                _ => None,
            })
            .collect();
        assert_eq!(removes, [(0.0, duration as f32)], "duration {duration} ms ease {ease}");
    }
}

#[test]
fn safe_padding_trace() {
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, child, 0);
    for edge in 0..4 {
        ui.set_style_value(root, 17 + edge, if edge == 2 { 21 } else { 20 }, 7.0);
    }
    ui.layout(root, 390., 844.);
    let pads = || (0..4).map(|k| ui.pad_at(ui.index(root), k)).collect::<Vec<_>>();
    assert_eq!(pads(), [7.; 4]);
    for (keyboard, bottom) in [(0., 41.), (336., 343.), (16., 41.)] {
        ui.set_insets(crate::ui::environment::Insets { safe: [47., 3., 34., 4.], keyboard });
        ui.layout(root, 390., 844.);
        let trace = (0..4).map(|k| ui.pad_at(ui.index(root), k)).collect::<Vec<_>>();
        assert_eq!(trace, [54., 10., bottom, 11.]);
        assert_eq!(&ui.node_box(child)[..2], &[11., 54.]);
    }
}

#[test]
fn color_change_with_identical_layout_keeps_measurement() {
    let mut ui = Ui::new();
    let props = |color, w| StyleProps { mask: B_COLOR | B_W, color, w, w_mode: 1, ..StyleProps::default() };
    ui.register_styles(&capability_table(&[
        (0, 0, props(0xff, 50.0)), (0, 0, props(0xff00ff, 50.0)), (0, 0, props(0xff00ff, 70.0)),
    ])).unwrap();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, child, 0);
    ui.set_style(child, 1);
    ui.layout(root, 200.0, 100.0);
    ui.clear_dirty();
    let laid = ui.computations;
    ui.set_style(child, 2);
    assert_eq!(ui.style(child).color, 0xff00ff);
    assert_ne!(ui.dirty_flags(child) & D_PAINT, 0);
    // A color-only change keeps the measurement: the next layout computes nothing.
    ui.layout(root, 200.0, 100.0);
    assert_eq!(ui.computations, laid);
    ui.set_style(child, 3);
    ui.layout(root, 200.0, 100.0);
    assert!(ui.computations > laid);
    assert_eq!(ui.node_box(child)[2], 70.0);
}
/// A line break asks the grapheme segmenter only where something can combine: asking for every letter made Russian 40 times as slow.
#[test]
fn line_breaking_asks_the_segmenter_only_where_marks_can_combine() {
    use crate::ui::text_layout::SEG_CALLS;
    let calls = |s: &str| {
        let text: Vec<u16> = s.encode_utf16().cycle().take(4000).collect();
        SEG_CALLS.set(0);
        Ui::default().text_lines(&text, 800.0, 16.0, 400.0);
        SEG_CALLS.replace(0)
    };
    for s in ["быстрая лиса прыгает ", "γρήγορη καφέ αλεπού ", "الثعلب البني السريع ", "कमल नयन ", "กขคง จฉชซ "] {
        assert_eq!(calls(s), 0, "{s}");
    }
}

#[test]
fn animated_font_triples_are_reclaimed_when_unused_while_preserving_live_fonts() {
    let mut ui = Ui::default();
    ui.set_measure(Some(Box::new(EmbeddedFont)));
    let root = ui.create_element(1);
    let kept = ui.create_element(1);
    let kept_text = ui.create_text("kept".encode_utf16().collect::<Vec<_>>());
    let anim = ui.create_element(1);
    let anim_text = ui.create_text("anim".encode_utf16().collect::<Vec<_>>());
    ui.insert(root, kept, 0);
    ui.insert(kept, kept_text, 0);
    ui.insert(root, anim, 0);
    ui.insert(anim, anim_text, 0);
    // fontSize prop 41, lineHeight prop 43
    ui.set_style_value(kept, 41, 1, 19.5);
    ui.set_style_value(kept, 43, 1, 27.0);
    for step in 0..600 {
        ui.set_style_value(anim, 41, 1, 12.0 + f64::from(step) * 0.03125);
        ui.set_style_value(anim, 43, 1, 18.0 + f64::from(step) * 0.03125);
        ui.layout(root, 200.0, 200.0);
    }
    assert!(ui.interned_font_count() < 300, "font table grew unboundedly: {}", ui.interned_font_count());
    assert_eq!(ui.font_key(kept_text)[0], 19.5);
    assert_eq!(ui.font_key(kept_text)[1], 27.0);
}

#[test]
fn prepared_producer_commits_cleanly_after_intervening_clear_dirty_or_image_reset() {
    use crate::image::Decoded;
    use crate::transport::Transaction;
    use crate::ui::producer::Producer;
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    let img_node = ui.create_element(K_IMAGE as i32);
    ui.insert(root, child, 0);
    ui.insert(root, img_node, 0);
    ui.set_style_value(img_node, 0, 1, 10.0);
    ui.set_style_value(img_node, 1, 1, 10.0);
    let img1 = ui.images.add(Decoded { width: 1, height: 1, pixels: vec![0xff] }).unwrap();
    ui.set_image(img_node, img1, 1);
    ui.layout(root, 100.0, 100.0);
    let mut base = Producer::new(root);
    let _ = base.generate(&mut ui);
    // Remove child + release image so `removed` and `images.releases` are both non-empty during `prepare`.
    ui.remove(child);
    ui.set_image(img_node, 0, 0);
    ui.images.release(img1);
    let mut tx = Transaction::new();
    let (next, _) = base.prepare(&mut ui, None, &mut tx, false).unwrap();
    // Intervening clear_dirty and images.reset wipe both vectors before commit_baseline.
    ui.clear_dirty();
    ui.images.reset();
    next.commit_baseline(&mut base, &mut ui);
    assert!(ui.removed().is_empty());
    assert!(ui.images.releases().is_empty());
}
