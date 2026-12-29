// SharedBytes needs the real runtime and the test program's allocator (same as segments/channel.rs tests).
use lith_core_test_program as _;
use lith_runtime as _;
use lapis::ui::{
    hit_test::{self, HitTree, Node},
    motion_params as m,
    motion_state::*,
    scene::*,
    style::StyleProps,
    text,
};
use lapis::wire::{BoxFlag, MotionKind, Op};
/// Serialize host renderer tests sharing process-wide platform resources.
static SESSION: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

#[test]
fn a_refused_commit_is_prepared_again_with_the_same_records() {
    use lapis::ui::{producer::Producer, tree::{Ui}};
    fn tree() -> (Ui, i64) {
        let mut ui = Ui::new();
        let root = ui.create_element(1);
        let label = ui.create_text(std::sync::Arc::<[u16]>::from([65u16, 66]));
        ui.insert(root, label, 0);
        ui.layout(root, 100.0, 100.0);
        (ui, root)
    }
    let (mut old_ui, root) = tree();
    let old = Producer::new(root).generate(&mut old_ui).tx;
    let (mut new_ui, root) = tree();
    let mut new = lapis::transport::Transaction::new();
    let mut baseline = Producer::new(root);
    let (next, writes) = baseline.prepare(&mut new_ui, None, &mut new, false).unwrap();
    assert!(writes.is_empty());
    let expected = old.debug_records().collect::<Vec<_>>();
    let mut tiny = lapis::transport::Transport::new(lapis::transport::Config {
        ring_bytes: 256, ..Default::default()
    }).unwrap();
    // A frame waits in the queue, and this one does not fit beside it.
    let mut first = lapis::transport::Transaction::new();
    first.create(9).unwrap();
    tiny.commit(&mut first).unwrap();
    assert_eq!(tiny.commit(&mut new), Err(lapis::transport::Error::RingFull));
    assert_eq!(tiny.sequence(), 1);
    assert!(!new_ui.dirty().is_empty());
    drop(next);
    let mut retry = lapis::transport::Transaction::new();
    let (next, _) = baseline.prepare(&mut new_ui, None, &mut retry, false).unwrap();
    assert_eq!(retry.debug_records().collect::<Vec<_>>(), expected);
    let mut queue = lapis::transport::Transport::new(Default::default()).unwrap();
    assert_eq!(queue.commit(&mut retry), Ok(1));
    next.commit_baseline(&mut baseline, &mut new_ui);
    assert!(new_ui.dirty().is_empty());
    assert!(baseline.generate(&mut new_ui).commands.is_empty());
    assert_eq!(old.debug_records().collect::<Vec<_>>(), new.debug_records().collect::<Vec<_>>());
}

#[test]
fn motion_rounding() {
    let curve = m::curve(123.456789, 0.4, 0.0, 0.2, 1.0);
    assert_eq!(curve.duration.to_bits(), (123.456789f64 as f32).to_bits());
    assert_eq!(m::spring_visual(f64::NAN, 0.0).kind, MotionKind::None);
}
#[test]
fn reduced_motion_is_session_local() {
    let mut a = ReducedMotionPreference::default();
    let b = ReducedMotionPreference::default();
    assert!(a.set_user(true));
    assert!(!b.effective());
    assert!(!a.set_user(false));
}
#[test]
fn box_commands_enter_occupancy_hidden_and_layout() {
    let s = StyleProps {
        opacity: 0.75,
        transition: (T_SIZE | T_OPACITY) as u8,
        duration: 200,
        mask3: lapis::ui::style::M_DELAY,
        delay: 25.0,
        overflow_y: 2,
        ..StyleProps::default()
    };
    let input = BoxInput {
        id: 7,
        rect: [1.0, 2.0, 30.0, 40.0],
        first: true,
        entering: true,
        ..BoxInput::default()
    };
    let mut out = vec![];
    emit_box(&mut out, input, &s);
    assert_eq!(out.len(), 3);
    let Command::Box(start) = out[0] else {
        panic!()
    };
    assert_eq!(
        (
            start.x,
            start.y,
            start.w,
            start.h,
            start.opacity,
            start.flags,
            start.motion.kind
        ),
        (1.0, 2.0, 30.0, 0.0, 0.0, BoxFlag::Clip, MotionKind::None)
    );
    assert!(matches!(out[1], Command::Delay { id: 7, ms: 25.0 }));
    let Command::Box(end) = out[2] else { panic!() };
    assert_eq!(
        (end.h, end.opacity, end.motion.duration),
        (40.0, 0.75, 200.0)
    );
    assert_eq!(end.flags, BoxFlag::Clip | BoxFlag::NoMove);
    out.clear();
    emit_box(
        &mut out,
        BoxInput {
            first: false,
            entering: false,
            ..input
        },
        &s,
    );
    assert_eq!(out.len(), 2);
    assert!(matches!(out[0], Command::Delay { id: 7, ms: 25.0 }));
    let Command::Box(r) = out[1] else { panic!() };
    assert_eq!(r.flags, BoxFlag::Clip | BoxFlag::NoMove);
    assert_eq!((r.opacity, r.motion.kind, r.motion.duration), (0.75, MotionKind::Curve, 200.0));
    out.clear();
    emit_box(
        &mut out,
        BoxInput {
            hidden: true,
            entering: false,
            ..input
        },
        &s,
    );
    let Command::Box(r) = out[0] else { panic!() };
    assert_eq!(
        (r.opacity, r.flags, r.motion.kind),
        (0.0, BoxFlag::Clip, MotionKind::None)
    );
}
#[test]
fn paint_commands_keep_owned_targets_and_outline_inheritance() {
    let s = StyleProps {
        bg: 0x112233ff,
        outline_w: 2.0,
        outline_offset: 3.0,
        shadow: 2,
        ..StyleProps::default()
    };
    let mut out = vec![];
    emit_paint(
        &mut out,
        9,
        &s,
        false,
        0x556677ff,
    );
    assert_eq!(out.len(), 1);
    let Command::Paint(p) = out[0] else { panic!() };
    assert_eq!(
        (
            p.background,
            p.ringColor,
            p.ringWidth,
            p.ringOffset,
            p.ringOffsetColor
        ),
        (0x112233ff, 0x556677ff, 2.0, 3.0, 0)
    );
    assert_eq!(
        (p.shadowColor, p.shadowY, p.shadowBlur, p.shadowSpread),
        (0x1a, 4.0, 6.0, -1.0)
    );
    assert_eq!(
        (p.anim, p.motion.kind, p.motion.duration),
        (0, MotionKind::None, 0.0)
    );
}
#[test]
fn tailwind_shadow_presets_map_to_one_layer() {
    // SHADOW table: sm 1, md 2, (3 = SHADOW_CUSTOM), lg 4, xl 5, 2xl 6; first layer of Tailwind v3's box-shadow
    let cases: [(u8, (u32, f32, f32, f32, f32)); 6] = [
        (0, (0, 0.0, 0.0, 0.0, 0.0)),
        (1, (0x0d, 0.0, 1.0, 2.0, 0.0)),
        (2, (0x1a, 0.0, 4.0, 6.0, -1.0)),
        (4, (0x1a, 0.0, 10.0, 15.0, -3.0)),
        (5, (0x1a, 0.0, 20.0, 25.0, -5.0)),
        (6, (0x40, 0.0, 25.0, 50.0, -12.0)),
    ];
    for (kind, want) in cases {
        let s = StyleProps {
            shadow: kind,
            bg: 0xffffffff,
            ..StyleProps::default()
        };
        let mut out = vec![];
        emit_paint(&mut out, 1, &s, true, 0);
        let Command::Paint(p) = out[0] else { panic!() };
        assert_eq!(
            (p.shadowColor, p.shadowX, p.shadowY, p.shadowBlur, p.shadowSpread),
            want,
            "shadow kind {kind}"
        );
    }
}
#[test]
fn exit_commands_keep_old_generation_until_finished() {
    let mut out = vec![];
    // An immediate removal; animated exits come from the removed node's style (tree_tests).
    remove(&mut out, 0x23000007);
    let Command::Remove {
        id,
        opacity,
        motion,
    } = out[0]
    else {
        panic!()
    };
    assert_eq!((id, opacity, motion.kind), (0x23000007, 1.0, MotionKind::None));
    assert_ne!(id, group_id(0x24000007));
    out.clear();
    remove_after_exit(&mut out, 0x23000007, 450.0);
    assert!(matches!(out[0], Command::Delay { ms: 450.0, .. }));
    let Command::Remove {
        opacity, motion, ..
    } = out[1]
    else {
        panic!()
    };
    assert_eq!((opacity, motion.duration), (0.0, 1.0));
    out.clear();
    remove_after_exit(&mut out, 0x23000007, 0.0);
    assert!(matches!(out[0], Command::Remove { opacity: 1.0, .. }));
}
struct Tree {
    nodes: [Node; 4],
    scroll: [f64; 2],
    anchor: Option<[f64; 2]>,
}
impl HitTree for Tree {
    fn node(&self, id: u32) -> Node {
        self.nodes[id as usize]
    }
    fn first_child(&self, id: u32) -> u32 {
        if id == 1 {
            2
        } else {
            0
        }
    }
    fn next_sibling(&self, id: u32) -> u32 {
        if id == 2 {
            3
        } else {
            0
        }
    }
    fn parent(&self, id: u32) -> u32 {
        if id > 1 {
            1
        } else {
            0
        }
    }
    fn scroll(&self, _: u32) -> [f64; 2] {
        self.scroll
    }
    fn anchor_position(&self, id: u32) -> Option<[f64; 2]> {
        if id == 2 {
            self.anchor
        } else {
            None
        }
    }
}
#[test]
fn hit_order_clipping_scroll_anchor_and_inert() {
    let mut t = Tree {
        nodes: [Node::default(); 4],
        scroll: [0.0, 0.0],
        anchor: None,
    };
    t.nodes[1].rect = [10.0, 20.0, 100.0, 100.0];
    t.nodes[2].rect = [0.0, 0.0, 20.0, 20.0];
    t.nodes[3].rect = t.nodes[2].rect;
    assert_eq!(hit_test::hit_test(&t, 1, 15.0, 25.0), 3);
    t.nodes[2].positioned = true;
    assert_eq!(hit_test::hit_test(&t, 1, 15.0, 25.0), 2);
    t.nodes[2].inert = true;
    assert_eq!(hit_test::hit_test(&t, 1, 15.0, 25.0), 3);
    t.nodes[2].inert = false;
    t.nodes[3].hidden = true;
    t.nodes[1].overflow = 1;
    t.scroll = [0.0, 30.0];
    assert_eq!(hit_test::hit_test(&t, 1, 15.0, 25.0), 1);
    t.anchor = Some([12.0, 22.0]);
    assert_eq!(hit_test::hit_test(&t, 1, 15.0, 25.0), 2);
    assert_eq!(hit_test::scroll_target(&t, 2), 1);
    t.nodes[1].absolute_subtree = true;
    t.anchor = Some([200.0, 200.0]);
    assert_eq!(hit_test::hit_test(&t, 1, 205.0, 205.0), 0);
    t.nodes[1].overflow = 0;
    assert_eq!(hit_test::hit_test(&t, 1, 205.0, 205.0), 2);
}
#[test]
fn utf16_measurement_preserves_code_units() {
    let units = [65, 0xd800, 0xdc00, 0xffff];
    assert_eq!(
        text::width(&units, 16.0, 400.0),
        units
            .iter()
            .map(|&u| text::advance(u as u32, 16.0, 400))
            .sum::<f64>()
    );
    assert_eq!(text::width(&[], 16.0, 700.0), 0.0);
    let regular = text::width(&units, 16.0, 400.0);
    assert!(
        (text::width(&units, 16.0, 700.0) - regular - 4.0 * text::extra(16.0, 700.0)).abs() < 1e-10
    );
    assert!(text::baseline(16.0, 24.0) > text::baseline(16.0, 16.0));
}
#[test]
fn image_fit_and_scroll_reveal() {
    let fill = image_rect([100.0, 60.0], [0.0; 4], [0.0; 4], [20.0, 20.0], 0).unwrap();
    assert_eq!(fill.dest, [0.0, 0.0, 100.0, 60.0]);
    assert_eq!(
        image_rect([100.0, 60.0], [0.0; 4], [0.0; 4], [20.0, 20.0], 1)
            .unwrap()
            .dest,
        [20.0, 0.0, 60.0, 60.0]
    );
    assert_eq!(
        image_rect([100.0, 60.0], [0.0; 4], [0.0; 4], [20.0, 20.0], 2)
            .unwrap()
            .dest,
        [0.0, -20.0, 100.0, 100.0]
    );
    assert_eq!(
        image_rect([100.0, 60.0], [0.0; 4], [0.0; 4], [20.0, 20.0], 4)
            .unwrap()
            .dest,
        [40.0, 20.0, 20.0, 20.0]
    );
    assert!(image_rect([10.0, 10.0], [0.0; 4], [5.0; 4], [20.0, 20.0], 1).is_none());
    assert_eq!(reveal(30.0, 10.0, 20.0, 100.0, [0.0; 2], 3, 500.0), 30.0);
    assert_eq!(reveal(30.0, 90.0, 20.0, 100.0, [0.0; 2], 3, 500.0), 40.0);
    assert_eq!(reveal(30.0, 90.0, 120.0, 100.0, [0.0; 2], 3, 500.0), 120.0);
}
#[test]
fn tracks_preserve_owned_channels_and_exit_units() {
    use lapis::ui::{motion_tracks as tracks, style::*};
    use lapis::wire::{KeyFill, Prop};
    let clear = tracks::clear_tracks(9, false);
    assert_eq!(
        clear.iter().map(|t| t.prop).collect::<Vec<_>>(),
        vec![Prop::Count]
    );
    assert_eq!((clear[0].loop_record, clear[0].flags), (false, 0));
    let clear = tracks::clear_tracks(9, true);
    assert_eq!(clear[0].prop, Prop::Count);
    assert_eq!((clear[0].loop_record, clear[0].flags), (true, 0));
    let ping = tracks::builtin(9, 2);
    assert_eq!(ping.len(), 3);
    assert_eq!(ping[2].prop, Prop::Opacity);
    assert_eq!(
        ping[2]
            .keys
            .iter()
            .map(|k| (k.offset, k.value))
            .collect::<Vec<_>>(),
        vec![(0.0, 1.0), (0.75, 0.0), (1.0, 0.0)]
    );
    let mut s = StyleProps {
        mask3: M_OUTO | M_OUTX | M_OUTY,
        out_o: 0.0,
        out_x: 0.5,
        out_x_mode: 1,
        out_y: 2.0,
        out_y_mode: 2,
        ..StyleProps::default()
    };
    let p = tracks::resolve(&s, ANIM_EXIT);
    assert_eq!(
        (p.duration, p.iterations, p.fill, p.curve),
        (150.0, 1.0, KeyFill::Forwards, [0.25, 0.1, 0.25, 1.0])
    );
    let ts = tracks::enter_exit(9, &s, false, [100.0, 80.0], 16.0, p);
    assert_eq!(
        ts.iter()
            .map(|t| (t.prop, t.keys[1].value))
            .collect::<Vec<_>>(),
        vec![(Prop::Opacity, 0.0), (Prop::X, 50.0), (Prop::Y, 32.0)]
    );
    assert!(tracks::initial_params(p, ANIM_ENTER, true).is_none());
    assert_eq!(
        tracks::initial_params(p, ANIM_EXIT, true).unwrap().duration,
        0.001
    );
    let h = tracks::animation_key(&s, ANIM_EXIT);
    s.out_x = -0.0;
    let minus = tracks::animation_key(&s, ANIM_EXIT);
    s.out_x = 0.0;
    assert_ne!(minus, tracks::animation_key(&s, ANIM_EXIT));
    assert_ne!(h, minus);
    // One width-relative track; inherit the animation curve for its first key.
    let data = [
        1.0,
        Prop::X as f64,
        2.0,
        1.0,
        0.0,
        0.5,
        0.0,
        0.0,
        0.0,
        0.0,
        0.0,
    ];
    let custom = tracks::custom(9, &data, 100.0, p).unwrap();
    assert_eq!(custom[0].keys[0].value, 50.0);
    assert_eq!(custom[0].keys[0].curve, p.curve);
    for n in 0..data.len() {
        assert!(tracks::custom(9, &data[..n], 100.0, p).is_none());
    }
}
#[test]
fn style_animation_restart_and_presence_exit() {
    use lapis::ui::{motion_tracks as tracks, style::*};
    let mut state = tracks::State::default();
    let mut s = StyleProps {
        animation: ANIM_EXIT as u8,
        mask3: M_OUTO,
        out_o: 0.0,
        ..StyleProps::default()
    };
    assert_eq!(state.exit_ms(&s), 150.0);
    let first = state
        .update(7, &s, false, [10.0, 20.0], 16.0, &[])
        .unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(state.exit_ms(&s), 0.0);
    assert!(state
        .update(7, &s, false, [10.0, 20.0], 16.0, &[])
        .unwrap()
        .is_empty());
    s.out_o = 0.2;
    assert_eq!(state.exit_ms(&s), 150.0);
    let changed = state
        .update(7, &s, false, [10.0, 20.0], 16.0, &[])
        .unwrap();
    assert_eq!(changed.len(), 2); // clear old, install replacement
    assert!(changed[0].keys.is_empty());
    s.animation = 1;
    let spin = state
        .update(7, &s, false, [10.0, 20.0], 16.0, &[])
        .unwrap();
    assert!(spin.iter().all(|t| t.prop != lapis::wire::Prop::Opacity));
    assert_eq!(spin.last().unwrap().keys[1].value, 360.0);
}
#[test]
fn scene_commands_reach_real_compositor() {
    let _serial = SESSION.lock();
    use lapis::{
        bindings::compositor::Session,
        transport::Config,
        ui::{producer::Producer, submit, tree::Ui},
    };
    // The embedded-width assertion below pins the reference renderer.
    let mut session = Session::start_with(Config {
        width: 16,
        height: 16,
        max_slots: 8,
        ring_bytes: 4096,
        event_capacity: 32,
        input_capacity: 4,
        ..Config::default()
    }, lapis::Display::reference())
    .unwrap();
    let mut ui = Ui::default();
    let mut producer = Producer::new(0);
    producer.configure_text(&mut ui, &session).unwrap();
    let units = [b'i' as u16, b'W' as u16];
    assert_eq!(
        ui.run_width(&units, 0, 2, 16.0, 400.0),
        lapis::ui::text::width(&units, 16.0, 400.0),
    );
    let mut s = StyleProps {
        opacity: 1.0,
        bg: 0xff0000ff,
        ..StyleProps::default()
    };
    let mut commands = vec![Command::Create(1), Command::Root(1)];
    emit_box(
        &mut commands,
        BoxInput {
            id: 1,
            rect: [0.0, 0.0, 16.0, 16.0],
            first: true,
            ..BoxInput::default()
        },
        &s,
    );
    emit_paint(&mut commands, 1, &s, true, 0);
    let mut tx = submit::transaction(&commands, false).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    assert_eq!(session.pixel(8, 8).unwrap(), 0xff0000ff);
    assert_eq!(session.transport().unwrap().presented(1).unwrap().w, 16.0);
    // Reduced motion still permits opacity but immediately applies layout size.
    commands.clear();
    s.duration = 1000;
    s.transition = T_SIZE as u8;
    emit_box(
        &mut commands,
        BoxInput {
            id: 1,
            rect: [0.0, 0.0, 8.0, 8.0],
            ..BoxInput::default()
        },
        &s,
    );
    let mut tx = submit::transaction(&commands, true).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    assert_eq!(session.transport().unwrap().presented(1).unwrap().w, 8.0);
    session.stop();
}
#[test]
fn live_tree_hit_adapter_and_stale_root() {
    use lapis::ui::{
        hit_test::UiHitTree,
        tree::{Ui},
    };
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, child, 0);
    let r = ui.index(root);
    let c = ui.index(child);
    for (i, v) in [0.0, 0.0, 100.0, 100.0].into_iter().enumerate() {
        ui.set_box_at(r, i as u32, v);
    }
    for (i, v) in [10.0, 20.0, 30.0, 40.0].into_iter().enumerate() {
        ui.set_box_at(c, i as u32, v);
    }
    let tree = UiHitTree {
        ui: &ui,
        transport: None,
        root,
    };
    assert_eq!(tree.pick(15.0, 25.0), child);
    assert_eq!(tree.absolute_position(c, 0), [10.0, 20.0]);
    ui.remove(root);
    assert_eq!(
        UiHitTree {
            ui: &ui,
            transport: None,
            root
        }
        .pick(15.0, 25.0),
        0
    );
}
#[test]
fn incremental_producer_create_attach_text_and_remove_order() {
    use lapis::ui::{
        producer::Producer,
        tree::{Ui},
    };
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let label = ui.create_text(std::sync::Arc::<[u16]>::from([65u16, 66]));
    ui.insert(root, label, 0);
    ui.layout(root, 100.0, 100.0);
    let mut producer = Producer::new(root);
    let first = producer.generate(&mut ui);
    assert!(matches!(first.commands[0],Command::Create(id) if id==group_id(root as u32)));
    assert!(matches!(first.commands[1],Command::Create(id) if id==group_id(label as u32)));
    assert!(matches!(first.commands[2],Command::Root(id) if id==group_id(root as u32)));
    assert!(
        matches!(first.commands[3],Command::Insert {parent,before:0,..} if parent==group_id(root as u32))
    );
    let (rec, glyphs) = first
        .commands
        .iter()
        .find_map(|c| {
            if let Command::Glyphs(r, g) = c {
                Some((r, g))
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(rec.color, 0x000000ff);
    assert_eq!(glyphs.len(), 2);
    assert_eq!(glyphs[0].glyph, lapis::text_resources::glyph_of(65));
    assert_eq!(glyphs[1].x, text::advance(65, rec.size as f64, 400) as f32);
    assert!(ui.dirty().is_empty());
    assert!(producer.generate(&mut ui).commands.is_empty());
    ui.remove(label);
    let replacement = ui.create_text(std::sync::Arc::<[u16]>::from([67u16]));
    ui.insert(root, replacement, 0);
    ui.layout(root, 100.0, 100.0);
    let second = producer.generate(&mut ui);
    assert!(matches!(second.commands[0],Command::Remove {id,..} if id==group_id(label as u32)));
    assert!(matches!(second.commands[1],Command::Create(id) if id==group_id(replacement as u32)));
    assert!(matches!(second.commands[2],Command::Insert {id,parent,before:0} if id==group_id(replacement as u32) && parent==group_id(root as u32)));
    assert_ne!(group_id(label as u32), group_id(replacement as u32));
    assert_eq!(
        second
            .commands
            .iter()
            .filter(|c| matches!(c,Command::Glyphs(_,g) if g.len()==1))
            .count(),
        1
    );
}
#[test]
fn platform_shape_cache_owns_utf16_clusters_and_failure() {
    use lapis::ui::platform_text::{Backend, Shaped, SharedText, NO_GLYPH};
    use std::{cell::Cell, rc::Rc};
    struct Fake(Rc<Cell<usize>>);
    impl Backend for Fake {
        fn font(&mut self, weight: u32) -> u32 {
            assert!((100..=900).contains(&weight));
            weight
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> {
            Some([10.0, 2.0, 0.0])
        }
        fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
            self.0.set(self.0.get() + 1);
            Shaped {
                width: if units == [0xffff] {
                    -1.0
                } else {
                    units.len() as f64 * 5.0
                },
                advances: vec![5.0; units.len()],
                glyphs: units
                    .iter()
                    .map(|&u| if u == 0xdc00 { NO_GLYPH } else { u as u32 })
                    .collect(),
                faces: vec![7; units.len()],
            }
        }
    }
    let calls = Rc::new(Cell::new(0));
    let text = SharedText::new(Fake(calls.clone()));
    let units = vec![65, 0xd800, 0xdc00];
    let a = text.shape(&units, 16.0, 450);
    drop(units);
    let b = text.shape(&[65, 0xd800, 0xdc00], 16.0, 450);
    assert!(std::sync::Arc::ptr_eq(&a, &b));
    assert_eq!(calls.get(), 1);
    assert_eq!(a.prefix, vec![0.0, 5.0, 10.0, 15.0]);
    assert_eq!(a.glyphs, vec![65, 0xd800, NO_GLYPH]);
    assert_eq!(text.baseline(16.0, 20.0, 450), 14.0);
    let failure = text.shape(&[0xffff], 16.0, 450);
    assert_eq!(failure.prefix, vec![0.0, 0.0]);
    assert_eq!(failure.glyphs, vec![NO_GLYPH]);
    // The same shape service feeds layout and SetTextRun production.
    use lapis::ui::{
        producer::Producer,
        tree::{Ui},
    };
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let label = ui.create_text(std::sync::Arc::<[u16]>::from([65, 0xd800, 0xdc00]));
    ui.insert(root, label, 0);
    let mut producer = Producer::new(root);
    producer.set_platform_text(&mut ui, text);
    ui.layout(root, 100.0, 100.0);
    let frame = producer.generate(&mut ui);
    let glyphs = frame
        .commands
        .iter()
        .find_map(|c| {
            if let Command::TextRun(_, g) = c {
                Some(g)
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(glyphs.len(), 2);
    assert_eq!(glyphs[1].glyph, 0xd800);
    assert_eq!(glyphs[1].x, 5.0);
}
#[test]
fn scroll_requests_accumulate_then_reclamp_and_ignore_stale_handles() {
    use lapis::ui::{
        scroll::ScrollState,
        tree::{Ui},
    };
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, child, 0);
    ui.set_style_value(root, 35, 1, 1.0);
    // Explicit child height overflows a 50px viewport.
    ui.set_style_value(child, 1, 1, 200.0);
    ui.layout(root, 100.0, 50.0);
    let mut scroll = ScrollState::default();
    scroll.scroll_to(&ui, None, root, [0.0, 10.0], 2, false, false);
    scroll.scroll_to(&ui, None, root, [0.0, 20.0], 2, true, true);
    assert_eq!(scroll.current(root, 1, None), 30.0);
    let out = scroll.flush(&ui, root, None, |_| true);
    assert_eq!(out.len(), 2);
    let Command::Animate(r) = out[1] else {
        panic!()
    };
    assert_eq!(r.target, 30.0);
    assert_eq!(r.motion.duration, 300.0);
    assert_eq!(scroll.current(root, 1, None), 0.0);
    scroll.scroll_to(&ui, None, root, [0.0, 999.0], 2, false, false);
    ui.remove(root);
    assert!(scroll.flush(&ui, root, None, |_| true).is_empty());
}
#[test]
fn image_upload_keeps_scene_command_order_and_single_ownership() {
    use lapis::ui::{
        producer::Producer,
        tree::{Ui},
    };
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let image = ui.create_element(6);
    ui.insert(root, image, 0);
    let resource = ui
        .images
        .add(lapis::image::Decoded {
            width: 1,
            height: 1,
            pixels: vec![0xff0000ff],
        })
        .unwrap();
    ui.set_image(image, resource, 1);
    ui.layout(root, 10.0, 10.0);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    assert!(frame.commands.iter().any(|c| matches!(c, Command::Image(r) if r.image == resource)));
    let ops = |tx: &lapis::transport::Transaction| tx.debug_records().map(|r| (r[0] & 0xffff, r[1])).collect::<Vec<_>>();
    let records = ops(&frame.tx);
    let uploads: Vec<_> = (0..records.len()).filter(|&i| records[i].0 == Op::UploadImage).collect();
    let &[upload] = uploads.as_slice() else { panic!("{records:?}") };
    assert_eq!(records[upload].1, resource);
    assert!(upload > 2);
    assert_eq!(records[upload + 1], (Op::SetImage, group_id(image as u32)));
    assert!(ui.images.take_upload(resource).is_none());
    assert!(ops(&producer.generate(&mut ui).tx).iter().all(|r| r.0 != Op::UploadImage));
}
#[test]
fn actual_encoded_scene_dump_matches_wire_words() {
    let s = StyleProps {
        opacity: 0.5,
        bg: 0x123456ff,
        ..StyleProps::default()
    };
    let mut commands = vec![Command::Create(7), Command::Root(7)];
    emit_box(
        &mut commands,
        BoxInput {
            id: 7,
            rect: [1.25, 2.5, 30.0, 40.0],
            first: true,
            ..Default::default()
        },
        &s,
    );
    emit_paint(&mut commands, 7, &s, true, 0xff);
    let tx = lapis::ui::submit::transaction(&commands, false).unwrap();
    let dump = Dump::new(&tx);
    assert_eq!(dump.count(), 4);
    assert_eq!(dump.word(0, 0), Some(lapis::wire::Op::Create | (1 << 16)));
    assert_eq!(dump.word(1, 0), Some(lapis::wire::Op::SetRoot | (1 << 16)));
    assert_eq!(dump.word(2, 0), Some(lapis::wire::Op::SetBox | (7 << 16)));
    assert_eq!(dump.word(2, 1), Some(7));
    assert_eq!(dump.float(2, 2), Some(1.25));
    assert_eq!(dump.float(2, 3), Some(2.5));
    assert_eq!(dump.float(2, 4), Some(30.0));
    assert_eq!(dump.float(2, 5), Some(40.0));
    assert_eq!(dump.float(2, 6), Some(0.5));
    assert_eq!(dump.word(2, 7), Some(0));
    assert_eq!(dump.word(3, 2), Some(0x123456ff));
    assert_eq!(dump.word(4, 0), None);
    assert_eq!(dump.word(0, usize::MAX), None);
}

#[test]
fn textarea_and_multiline_text_emit_lines_without_newline_fallback_glyphs() {
    use lapis::{
        text_resources as font,
        ui::{
            producer::Producer,
            tree::{EmbeddedFont, Ui},
        },
    };

    let fallback = font::glyph_of(10);
    assert_eq!(fallback, font::glyph_of(63)); // '?' fallback glyph
    let lh = 24.0;
    let fs = 16.0;
    let base = text::baseline(fs, lh) as f32;

    let emit_textarea = |value: &str| {
        let mut ui = Ui::new();
        ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = ui.create_element(1);
        let area = ui.create_element(8); // K_TEXTAREA
        let units: Vec<u16> = value.encode_utf16().collect();
        let label = ui.create_text(units.clone());
        ui.insert(root, area, 0);
        ui.insert(area, label, 0);
        ui.set_field_text(area, units).unwrap();
        ui.set_style_value(area, 0, 1, 200.0);
        ui.layout(root, 200.0, 200.0);
        let box_h = ui.node_box(label)[3];
        let mut producer = Producer::new(root);
        let frame = producer.generate(&mut ui);
        let glyphs = frame
            .commands
            .iter()
            .find_map(|c| match c {
                Command::Glyphs(_, g) => Some(g.clone()),
                _ => None,
            })
            .expect("expected embedded Glyphs command");
        (box_h, glyphs, frame)
    };

    // Single \n: "AB\nCD" -> 2 lines, 4 glyphs, zero '?' fallback glyphs.
    let (h, glyphs, _) = emit_textarea("AB\nCD");
    assert_eq!(h, 2.0 * lh);
    assert_eq!(glyphs.len(), 4);
    assert!(glyphs.iter().all(|g| g.glyph != fallback));
    assert_eq!(glyphs[0].glyph, font::glyph_of('A' as u32));
    assert_eq!(glyphs[0].x, 0.0);
    assert_eq!(glyphs[0].y, base);
    assert_eq!(glyphs[1].glyph, font::glyph_of('B' as u32));
    assert_eq!(glyphs[1].y, base);
    assert_eq!(glyphs[2].glyph, font::glyph_of('C' as u32));
    assert_eq!(glyphs[2].x, 0.0);
    assert_eq!(glyphs[2].y, base + lh as f32);
    assert_eq!(glyphs[3].glyph, font::glyph_of('D' as u32));
    assert_eq!(glyphs[3].y, base + lh as f32);

    // Consecutive \n\n (blank line): "A\n\nB" -> 3 lines, y jumps by 2 * lh, zero '?'.
    let (h, glyphs, _) = emit_textarea("A\n\nB");
    assert_eq!(h, 3.0 * lh);
    assert_eq!(glyphs.len(), 2);
    assert!(glyphs.iter().all(|g| g.glyph != fallback));
    assert_eq!(glyphs[0].glyph, font::glyph_of('A' as u32));
    assert_eq!(glyphs[0].y, base);
    assert_eq!(glyphs[1].glyph, font::glyph_of('B' as u32));
    assert_eq!(glyphs[1].x, 0.0);
    assert_eq!(glyphs[1].y, base + (2.0 * lh) as f32);

    // CRLF (\r\n): "A\r\nB\r\nC" -> 3 lines, neither \r nor \n emitted as '?'.
    let (h, glyphs, _) = emit_textarea("A\r\nB\r\nC");
    assert_eq!(h, 3.0 * lh);
    assert_eq!(glyphs.len(), 3);
    assert!(glyphs.iter().all(|g| g.glyph != fallback));
    assert_eq!(glyphs[0].glyph, font::glyph_of('A' as u32));
    assert_eq!(glyphs[0].y, base);
    assert_eq!(glyphs[1].glyph, font::glyph_of('B' as u32));
    assert_eq!(glyphs[1].x, 0.0);
    assert_eq!(glyphs[1].y, base + lh as f32);
    assert_eq!(glyphs[2].glyph, font::glyph_of('C' as u32));
    assert_eq!(glyphs[2].x, 0.0);
    assert_eq!(glyphs[2].y, base + (2.0 * lh) as f32);

    // Single-line nowrap + truncate still emits one line with ellipsis.
    let mut ui = Ui::new();
    ui.set_measure(Some(Box::new(EmbeddedFont)));
    let root = ui.create_element(1);
    let box_el = ui.create_element(1);
    let long = ui.create_text("ABCDEFGHIJKLMNOP".encode_utf16().collect::<Vec<_>>());
    ui.insert(root, box_el, 0);
    ui.insert(box_el, long, 0);
    ui.set_style_value(box_el, 0, 1, 50.0); // width: 50px
    ui.set_style_value(box_el, 44, 1, 1.0); // whitespace: nowrap
    ui.set_style_value(box_el, 45, 1, 1.0); // text_overflow: ellipsis
    ui.set_style_value(box_el, 34, 1, 2.0); // overflow_x: hidden
    ui.layout(root, 200.0, 200.0);
    assert_eq!(ui.node_box(long)[3], lh);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let glyphs = frame
        .commands
        .iter()
        .find_map(|c| match c {
            Command::Glyphs(_, g) => Some(g.clone()),
            _ => None,
        })
        .unwrap();
    let dot = font::glyph_of('.' as u32);
    assert!(glyphs.len() >= 3);
    assert!(glyphs.iter().all(|g| g.y == base));
    assert_eq!(
        glyphs[glyphs.len() - 3..].iter().map(|g| g.glyph).collect::<Vec<_>>(),
        vec![dot, dot, dot]
    );
}

#[test]
fn platform_text_emit_breaks_at_lf_blank_lines_and_crlf() {
    use lapis::ui::{
        platform_text::SharedText,
        producer::Producer,
        tree::{Ui},
    };


    let shared = SharedText::new(MonoBackend);
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let area = ui.create_element(8);
    let label = ui.create_text("AB\n\nCD\r\nE".encode_utf16().collect::<Vec<_>>());
    ui.insert(root, area, 0);
    ui.insert(area, label, 0);
    ui.set_style_value(area, 0, 1, 200.0);
    let mut producer = Producer::new(root);
    producer.set_platform_text(&mut ui, shared.clone());
    ui.layout(root, 200.0, 200.0);
    assert_eq!(ui.node_box(label)[3], 96.0); // 4 lines * 24px

    let frame = producer.generate(&mut ui);
    let glyphs = frame
        .commands
        .iter()
        .find_map(|c| match c {
            Command::TextRun(_, g) => Some(g.clone()),
            _ => None,
        })
        .expect("expected TextRun command");
    let base = shared.baseline(16.0, 24.0, 400) as f32;
    assert_eq!(glyphs.len(), 5); // A, B, C, D, E — zero \n or \r glyphs
    assert!(glyphs.iter().all(|g| g.glyph != 10 && g.glyph != 13));
    assert_eq!((glyphs[0].glyph, glyphs[0].x, glyphs[0].y), ('A' as u32, 0.0, base));
    assert_eq!((glyphs[1].glyph, glyphs[1].x, glyphs[1].y), ('B' as u32, 8.0, base));
    assert_eq!((glyphs[2].glyph, glyphs[2].x, glyphs[2].y), ('C' as u32, 0.0, base + 48.0));
    assert_eq!((glyphs[3].glyph, glyphs[3].x, glyphs[3].y), ('D' as u32, 8.0, base + 48.0));
    assert_eq!((glyphs[4].glyph, glyphs[4].x, glyphs[4].y), ('E' as u32, 0.0, base + 72.0));

    // Also verify real macOS/iOS CoreText SystemFonts shapes & emits multiline text cleanly.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        let sys = SharedText::new(lapis::ui::platform_text::SystemFonts);
        let mut ui = Ui::new();
        let root = ui.create_element(1);
        let area = ui.create_element(8);
        let label = ui.create_text("AB\n\nCD\r\nE".encode_utf16().collect::<Vec<_>>());
        ui.insert(root, area, 0);
        ui.insert(area, label, 0);
        ui.set_style_value(area, 0, 1, 200.0);
        let mut producer = Producer::new(root);
        producer.set_platform_text(&mut ui, sys.clone());
        ui.layout(root, 200.0, 200.0);
        assert_eq!(ui.node_box(label)[3], 96.0);
        let frame = producer.generate(&mut ui);
        let glyphs = frame
            .commands
            .iter()
            .find_map(|c| match c {
                Command::TextRun(_, g) => Some(g.clone()),
                _ => None,
            })
            .expect("expected TextRun command from SystemFonts");
        let sys_base = sys.baseline(16.0, 24.0, 400) as f32;
        assert_eq!(glyphs.len(), 5);
        assert_eq!(glyphs[0].x, 0.0);
        assert_eq!(glyphs[0].y, sys_base);
        assert!(glyphs[1].x > 0.0);
        assert_eq!(glyphs[1].y, sys_base);
        assert_eq!(glyphs[2].x, 0.0);
        assert_eq!(glyphs[2].y, sys_base + 48.0);
        assert!(glyphs[3].x > 0.0);
        assert_eq!(glyphs[3].y, sys_base + 48.0);
        assert_eq!(glyphs[4].x, 0.0);
        assert_eq!(glyphs[4].y, sys_base + 72.0);
    }
}
#[test]
fn single_side_borders_reach_the_paint_record_image_box_reveal_and_compositor() {
    // With unequal border widths PaintRec carries each side (borderWidth is the largest); with four equal sides the per-side values are all 0 (= all sides are borderWidth)
    use lapis::ui::style::{B_BORDERW, M_BORDERL, M_BORDERT};
    let mut s = StyleProps { opacity: 1.0, bg: 0xffffffff, border_color: 0xff0000ff, ..StyleProps::default() };
    s.mask3 = M_BORDERT | M_BORDERL;
    s.border_t = 4.0;
    s.border_l = 2.0;
    let mut out = vec![];
    emit_paint(&mut out, 1, &s, true, 0);
    let Command::Paint(p) = out[0] else { panic!() };
    assert_eq!([p.borderWidth, p.borderTop, p.borderRight, p.borderBottom, p.borderLeft], [4.0, 4.0, 0.0, 0.0, 2.0]);
    assert_eq!(p.borderColor, 0xff0000ff);
    let uniform = StyleProps { mask: B_BORDERW, border_w: 2.0, ..s.clone() };
    let uniform = StyleProps { mask3: 0, ..uniform };
    out.clear();
    emit_paint(&mut out, 1, &uniform, true, 0);
    let Command::Paint(q) = out[0] else { panic!() };
    assert_eq!([q.borderWidth, q.borderTop, q.borderRight, q.borderBottom, q.borderLeft], [2.0, 0.0, 0.0, 0.0, 0.0]);
    // Image content box and scroll reveal use each side
    assert_eq!(image_rect([100.0, 60.0], [0.0; 4], [2.0, 4.0, 6.0, 8.0], [20.0, 20.0], 0).unwrap().dest, [8.0, 2.0, 88.0, 52.0]);
    assert_eq!(reveal(0.0, 50.0, 10.0, 40.0, [4.0, 6.0], 2, 500.0), 50.0 + 10.0 - 4.0 - 30.0);
    // Compositor: border color on top 4 and left 2, no border on right and bottom
    use lapis::{bindings::compositor::Session, transport::Config, ui::submit};
    let _serial = SESSION.lock();
    let mut session = Session::start(Config { width: 16, height: 16, max_slots: 8, ring_bytes: 4096, event_capacity: 32, input_capacity: 4, ..Config::default() }).unwrap();
    let mut commands = vec![Command::Create(1), Command::Root(1)];
    emit_box(&mut commands, BoxInput { id: 1, rect: [0.0, 0.0, 16.0, 16.0], first: true, ..BoxInput::default() }, &s);
    emit_paint(&mut commands, 1, &s, true, 0);
    let mut tx = submit::transaction(&commands, false).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    let (red, white) = (u32::from_le_bytes([255, 0, 0, 255]), 0xffffffff);
    assert_eq!([session.pixel(8, 1).unwrap(), session.pixel(8, 3).unwrap(), session.pixel(8, 4).unwrap()], [red, red, white], "top 4");
    assert_eq!([session.pixel(0, 8).unwrap(), session.pixel(1, 8).unwrap(), session.pixel(2, 8).unwrap()], [red, red, white], "left 2");
    assert_eq!([session.pixel(15, 8).unwrap(), session.pixel(8, 15).unwrap()], [white, white], "no right / bottom border");
}
#[test]
fn fixed_groups_are_placed_from_the_window_origin_and_escape_ancestor_clips() {
    // A fixed group (BoxFlag::Fixed from position 4) ignores its parent's origin, scroll and clip; opacity still applies.
    use lapis::{bindings::compositor::Session, transport::Config, ui::submit};
    let _serial = SESSION.lock();
    let mut session = Session::start(Config { width: 16, height: 16, max_slots: 8, ring_bytes: 4096, event_capacity: 32, input_capacity: 4, ..Config::default() }).unwrap();
    let white = StyleProps { opacity: 1.0, bg: 0xffffffff, ..StyleProps::default() };
    let blue = StyleProps { opacity: 1.0, bg: 0x0000ffff, overflow_y: 2, ..StyleProps::default() };
    let red = StyleProps { opacity: 1.0, bg: 0xff0000ff, position: 4, ..StyleProps::default() };
    let mut commands = vec![Command::Create(1), Command::Root(1), Command::Create(2), Command::Insert { id: 2, parent: 1, before: 0 }, Command::Create(3), Command::Insert { id: 3, parent: 2, before: 0 }];
    for (id, rect, s) in [(1, [0.0, 0.0, 16.0, 16.0], &white), (2, [2.0, 2.0, 4.0, 4.0], &blue), (3, [8.0, 8.0, 4.0, 4.0], &red)] {
        emit_box(&mut commands, BoxInput { id, rect, first: true, ..BoxInput::default() }, s);
        emit_paint(&mut commands, id, s, true, 0);
    }
    let Some(Command::Box(b)) = commands.iter().find(|c| matches!(c, Command::Box(b) if b.id == 3)) else { panic!() };
    assert_ne!(b.flags & lapis::wire::BoxFlag::Fixed, 0);
    let mut tx = submit::transaction(&commands, false).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    let (red, blue, white) = (u32::from_le_bytes([255, 0, 0, 255]), u32::from_le_bytes([0, 0, 255, 255]), 0xffffffffu32);
    // window (8, 8), not parent-relative (10, 10), and not clipped to the parent's 2..6
    assert_eq!([session.pixel(8, 8).unwrap(), session.pixel(11, 11).unwrap(), session.pixel(12, 12).unwrap()], [red, red, white]);
    assert_eq!([session.pixel(3, 3).unwrap(), session.pixel(7, 7).unwrap()], [blue, white]);
}

/// Adjacent text nodes break lines together; on the platform glyph path each node emits its own part, coordinates continuing from the previous one
#[test]
fn platform_text_emits_each_inline_piece_at_its_paragraph_position() {
    use lapis::ui::{
        platform_text::SharedText,
        producer::Producer,
        tree::{Ui},
    };
    let shared = SharedText::new(MonoBackend);
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let label = ui.create_element(2);
    ui.insert(root, label, 0);
    let pieces = ["AB ", "CD", "E FG"].map(|s| ui.create_text(s.encode_utf16().collect::<Vec<_>>()));
    for t in pieces {
        ui.insert(label, t, 0);
    }
    ui.set_style_value(label, 0, 1, 48.0); // 6 characters wide: AB CDE | FG
    let mut producer = Producer::new(root);
    producer.set_platform_text(&mut ui, shared.clone());
    ui.layout(root, 200.0, 200.0);
    assert_eq!(ui.node_box(label)[3], 48.0, "two lines for the whole paragraph");
    let frame = producer.generate(&mut ui);
    let base = shared.baseline(16.0, 24.0, 400) as f32;
    let runs: Vec<Vec<(u32, f32, f32)>> = frame
        .commands
        .iter()
        .filter_map(|c| match c {
            Command::TextRun(_, g) => Some(g.iter().map(|g| (g.glyph, g.x, g.y)).collect()),
            _ => None,
        })
        .collect();
    let c = |ch: char| ch as u32;
    assert_eq!(runs.len(), 3);
    assert!(runs.contains(&vec![(c('A'), 0.0, base), (c('B'), 8.0, base), (c(' '), 16.0, base)]));
    assert!(runs.contains(&vec![(c('C'), 24.0, base), (c('D'), 32.0, base)]));
    assert!(runs.contains(&vec![(c('E'), 40.0, base), (c('F'), 0.0, base + 24.0), (c('G'), 8.0, base + 24.0)]));
}

/// line-clamp lays out and draws only the first N lines; with text left over the last line is cut by the truncate rule and gets an ellipsis. Embedded and platform glyph paths agree.
#[test]
fn line_clamp_limits_lines_and_ends_the_last_line_with_an_ellipsis() {
    use lapis::{
        text_resources as font,
        ui::{
            platform_text::SharedText,
            producer::Producer,
            style::SV_LINE_CLAMP,
            tree::{EmbeddedFont, Ui},
        },
    };
    let lh = 24.0;
    // (text, width, clamp, platform glyphs) → (box height, glyphs per line)
    let run_ws = |value: &str, width: f64, clamp: f64, platform: bool, ws: f64| -> (f64, Vec<Vec<u32>>, Vec<f32>) {
        let mut ui = Ui::new();
        let shared = SharedText::new(MonoBackend);
        let mut producer;
        let root = ui.create_element(1);
        let el = ui.create_element(2);
        let label = ui.create_text(value.encode_utf16().collect::<Vec<_>>());
        ui.insert(root, el, 0);
        ui.insert(el, label, 0);
        ui.set_style_value(el, 0, 1, width);
        if ws >= 0.0 {
            ui.set_style_value(el, 44, 1, ws); // whitespace
        }
        if clamp >= 0.0 {
            ui.set_style_value(el, SV_LINE_CLAMP as i32 as u32, 1, clamp);
        }
        if platform {
            producer = Producer::new(root);
            producer.set_platform_text(&mut ui, shared.clone());
        } else {
            ui.set_measure(Some(Box::new(EmbeddedFont)));
            producer = Producer::new(root);
        }
        ui.layout(root, 400.0, 400.0);
        let h = ui.node_box(label)[3];
        let frame = producer.generate(&mut ui);
        let mut lines: Vec<Vec<u32>> = vec![];
        let mut xs = vec![];
        let mut last_y = f32::NAN;
        for c in &frame.commands {
            let g: Vec<(u32, f32, f32)> = match c {
                Command::Glyphs(_, g) => g.iter().map(|g| (g.glyph, g.x, g.y)).collect(),
                Command::TextRun(_, g) => g.iter().map(|g| (g.glyph, g.x, g.y)).collect(),
                _ => continue,
            };
            for (glyph, x, y) in g {
                if y != last_y {
                    lines.push(vec![]);
                    last_y = y;
                }
                lines.last_mut().unwrap().push(glyph);
                xs.push(x);
            }
        }
        (h, lines, xs)
    };
    let run = |value: &str, width: f64, clamp: f64, platform: bool| run_ws(value, width, clamp, platform, -1.0);
    let text_of = |platform: bool, line: &[u32]| -> String {
        line.iter()
            .map(|&g| if platform { char::from_u32(g).unwrap() } else if g == font::glyph_of(46) { '.' } else { (0..128u32).find(|&c| font::glyph_of(c) == g).map(|c| char::from_u32(c).unwrap()).unwrap_or('?') })
            .collect()
    };
    for platform in [false, true] {
        // Unlimited: 4 lines
        let (h, lines, _) = run("aa bb cc dd", 30.0, -1.0, platform);
        assert_eq!((h, lines.len()), (4.0 * lh, 4), "platform={platform}");
        // line-clamp-2: two lines, the second with an ellipsis (b is cut when "bb..." does not fit)
        let (h, lines, _) = run("aa bb cc dd", 30.0, 2.0, platform);
        assert_eq!((h, lines.len()), (2.0 * lh, 2), "platform={platform}");
        assert_eq!(text_of(platform, &lines[0]), "aa");
        assert!(text_of(platform, &lines[1]).ends_with("..."), "{:?}", text_of(platform, &lines[1]));
        // Text of exactly 2 lines: no ellipsis
        let (h, lines, _) = run("aa bb", 30.0, 2.0, platform);
        assert_eq!((h, lines.len()), (2.0 * lh, 2));
        assert_eq!(text_of(platform, &lines[1]), "bb");
        // 0 = none
        let (h, _, _) = run("aa bb cc dd", 30.0, 0.0, platform);
        assert_eq!(h, 4.0 * lh);
        // Explicit newlines count as lines: there is text after the first line, so with enough width the line is kept whole and followed by an ellipsis
        let (h, lines, _) = run_ws("a\nb\nc", 200.0, 1.0, platform, 4.0); // pre-line
        assert_eq!((h, lines.len()), (lh, 1));
        assert_eq!(text_of(platform, &lines[0]), "a...");
        // CJK: break per character, the last line cut until the ellipsis fits
        let (h, lines, xs) = run("你好世界你好世界你好世界你好世界", 32.0, 2.0, platform);
        assert_eq!((h, lines.len()), (2.0 * lh, 2), "platform={platform}");
        assert!(text_of(platform, &lines[1]).ends_with("..."));
        assert!(*xs.last().unwrap() < 32.0);
    }
}

/// line-clamp × shared line breaking: when one run of inline text is clamped, nodes before the cut draw their part and the ellipsis belongs to the node holding the cut
#[test]
fn line_clamp_puts_the_ellipsis_on_the_inline_piece_where_the_cut_falls() {
    use lapis::ui::{
        platform_text::SharedText,
        producer::Producer,
        style::SV_LINE_CLAMP,
        tree::{Ui},
    };
    let shared = SharedText::new(MonoBackend);
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let label = ui.create_element(2);
    ui.insert(root, label, 0);
    let pieces = ["aa ", "bb", " cc dd"].map(|s| ui.create_text(s.encode_utf16().collect::<Vec<_>>()));
    for t in pieces {
        ui.insert(label, t, 0);
    }
    // 7 characters wide: first line "aa bb" with text after it; "aa b" + "..." just fits, the cut lands in the second node
    ui.set_style_value(label, 0, 1, 56.0);
    ui.set_style_value(label, SV_LINE_CLAMP as i32 as u32, 1, 1.0);
    let mut producer = Producer::new(root);
    producer.set_platform_text(&mut ui, shared.clone());
    ui.layout(root, 200.0, 200.0);
    assert_eq!(ui.node_box(label)[3], 24.0);
    let frame = producer.generate(&mut ui);
    let runs: Vec<(u32, String, Vec<f32>)> = frame
        .commands
        .iter()
        .filter_map(|c| match c {
            Command::TextRun(r, g) => Some((r.id, g.iter().map(|g| char::from_u32(g.glyph).unwrap()).collect(), g.iter().map(|g| g.x).collect())),
            _ => None,
        })
        .collect();
    let of = |h: i64| runs.iter().find(|r| r.0 == group_id(h as u32)).unwrap().clone();
    assert_eq!((of(pieces[0]).1, of(pieces[0]).2), ("aa ".to_string(), vec![0.0, 8.0, 16.0]));
    assert_eq!((of(pieces[1]).1, of(pieces[1]).2), ("b...".to_string(), vec![24.0, 32.0, 40.0, 48.0]));
    assert_eq!(of(pieces[2]).1, "");
}
#[test]
fn single_corners_reach_the_paint_record_and_the_compositor_draws_and_clips_each_corner() {
    // With unequal corners PaintRec carries each corner (radius is the largest); with four equal corners (also when written as one) the per-corner values are all 0 (= all corners are radius)
    use lapis::ui::style::{B_RADIUS, T_RADIUSBL, T_RADIUSBR, T_RADIUSTL, T_RADIUSTR};
    let mut s = StyleProps { opacity: 1.0, bg: 0xff0000ff, mask: B_RADIUS, radius: 4.0, overflow_y: 2, ..StyleProps::default() };
    s.mask4 = T_RADIUSTL | T_RADIUSBR;
    s.radius_tl = 8.0;
    s.radius_br = 0.0;
    let mut out = vec![];
    emit_paint(&mut out, 1, &s, true, 0);
    let Command::Paint(p) = out[0] else { panic!() };
    assert_eq!([p.radius, p.radiusTopLeft, p.radiusTopRight, p.radiusBottomRight, p.radiusBottomLeft], [8.0, 8.0, 4.0, 0.0, 4.0]);
    let all = StyleProps { mask4: T_RADIUSTL | T_RADIUSTR | T_RADIUSBR | T_RADIUSBL, radius_tl: 6.0, radius_tr: 6.0, radius_br: 6.0, radius_bl: 6.0, ..s.clone() };
    out.clear();
    emit_paint(&mut out, 1, &all, true, 0);
    let Command::Paint(q) = out[0] else { panic!() };
    assert_eq!([q.radius, q.radiusTopLeft, q.radiusTopRight, q.radiusBottomRight, q.radiusBottomLeft], [6.0, 0.0, 0.0, 0.0, 0.0]);
    // A transparent box with one round corner and the rest 0 must also send SetPaint (needed for clipping)
    let only = StyleProps { opacity: 1.0, mask4: T_RADIUSTR, radius_tr: 3.0, ..StyleProps::default() };
    out.clear();
    emit_paint(&mut out, 1, &only, true, 0);
    assert!(matches!(out[0], Command::Paint(r) if r.radiusTopRight == 3.0 && r.radiusTopLeft == 0.0));
    // Compositor: a red box on white with only the top left corner round (8), bottom right straight, others 4, filled with blue under overflow-hidden: clipping follows each corner
    use lapis::{bindings::compositor::Session, transport::Config, ui::submit};
    let _serial = SESSION.lock();
    let mut session = Session::start(Config { width: 16, height: 16, max_slots: 8, ring_bytes: 8192, event_capacity: 32, input_capacity: 4, ..Config::default() }).unwrap();
    let white = StyleProps { opacity: 1.0, bg: 0xffffffff, ..StyleProps::default() };
    let blue = StyleProps { opacity: 1.0, bg: 0x0000ffff, ..StyleProps::default() };
    let mut commands = vec![Command::Create(1), Command::Root(1), Command::Create(2), Command::Insert { id: 2, parent: 1, before: 0 }, Command::Create(3), Command::Insert { id: 3, parent: 2, before: 0 }];
    for (id, s) in [(1, &white), (2, &s), (3, &blue)] {
        emit_box(&mut commands, BoxInput { id, rect: [0.0, 0.0, 16.0, 16.0], first: true, ..BoxInput::default() }, s);
        emit_paint(&mut commands, id, s, true, 0);
    }
    let mut tx = submit::transaction(&commands, false).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    let blue = u32::from_le_bytes([0, 0, 255, 255]);
    let px = |x, y| session.pixel(x, y).unwrap();
    assert_eq!([px(0, 0), px(1, 1), px(15, 15), px(8, 8)], [0xffffffff, 0xffffffff, blue, blue], "top-left 8 clipped, bottom-right square");
    assert_eq!([px(0, 15), px(15, 0)], [0xffffffff, 0xffffffff], "the other corners are 4");
    assert_eq!([px(4, 15), px(15, 4)], [blue, blue]);
    // The arc of the top left 8 is deeper than the top right 4: of points equally far from the corner, (1, 2) is outside the circle of 8, (14, 2) inside that of 4
    assert_eq!([px(1, 2), px(14, 2)], [0xffffffff, blue]);
}
#[test]
fn single_corners_shape_the_ring() {
    // ring follows each corner radius (ring corner = corner + offset + width, square stays square; corners of shadows: corner_tests in backend/cpu.rs)
    use lapis::ui::style::T_RADIUSTL;
    use lapis::{bindings::compositor::Session, transport::Config, ui::submit};
    let _serial = SESSION.lock();
    let mut session = Session::start(Config { width: 24, height: 24, max_slots: 8, ring_bytes: 8192, event_capacity: 32, input_capacity: 4, ..Config::default() }).unwrap();
    let white = StyleProps { opacity: 1.0, bg: 0xffffffff, ..StyleProps::default() };
    let card = StyleProps { opacity: 1.0, bg: 0x0000ffff, mask4: T_RADIUSTL, radius_tl: 8.0, ring_w: 3.0, ring_color: 0xff0000ff, ..StyleProps::default() };
    let mut commands = vec![Command::Create(1), Command::Root(1), Command::Create(2), Command::Insert { id: 2, parent: 1, before: 0 }];
    for (id, rect, s) in [(1, [0.0, 0.0, 24.0, 24.0], &white), (2, [6.0, 6.0, 12.0, 12.0], &card)] {
        emit_box(&mut commands, BoxInput { id, rect, first: true, ..BoxInput::default() }, s);
        emit_paint(&mut commands, id, s, true, 0);
    }
    let mut tx = submit::transaction(&commands, false).unwrap();
    session.commit(&mut tx).unwrap();
    session.step(16.0).unwrap();
    let (red, white) = (u32::from_le_bytes([255, 0, 0, 255]), 0xffffffffu32);
    let px = |x, y| session.pixel(x, y).unwrap();
    // ring from 3 to 6: top right, bottom right, bottom left are square (the corner pixel is ring color), top left is round (corner pixel not drawn)
    assert_eq!([px(20, 3), px(20, 20), px(3, 20)], [red, red, red]);
    assert_eq!(px(3, 3), white);
    assert_eq!([px(4, 12), px(12, 4)], [red, red], "the straight edges of the ring");
}

/// The Taffy engine rounds boxes to 1/64 px, so a text box sized to its own max-content width can be up to
/// 1/128 px narrower than the text. Painting must not break such a line (the calculator's "( )" key drew ")" on a second
/// line). Searches font sizes for widths that round down by more than the measuring tolerance and checks each paints on
/// one line, at the box height of one line.
#[test]
fn text_in_a_box_rounded_down_to_a_layout_unit_paints_on_one_line() {
    use lapis::ui::{
        producer::Producer,
        tree::{EmbeddedFont, Ui},
    };
    let mut rounded_down = 0;
    for tenth in 100..400 {
        let fs = tenth as f64 / 10.0;
        let mut ui = Ui::new();
        ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = ui.create_element(1);
        let row = ui.create_element(1);
        let label = ui.create_text("( )".encode_utf16().collect::<Vec<_>>());
        ui.insert(root, row, 0);
        ui.insert(row, label, 0);
        ui.set_style_value(row, 27, 1, 1.0); // display: flex
        ui.set_style_value(row, 29, 1, 2.0); // items-center: the text gets its fit-content (max-content) width
        ui.set_style_value(row, 41, 1, fs); // font-size
        ui.set_style_value(row, 43, 1, 24.0); // line-height
        ui.layout(root, 400.0, 200.0);
        let b = ui.node_box(label);
        let own = ui.extent(label)[0];
        assert!(b[2] * 64.0 == (b[2] * 64.0).round(), "boxes are in 1/64 px units");
        let mut producer = Producer::new(root);
        let frame = producer.generate(&mut ui);
        let glyphs = frame
            .commands
            .iter()
            .find_map(|c| match c {
                Command::Glyphs(_, g) => Some(g.clone()),
                _ => None,
            })
            .expect("glyphs");
        let unrounded = {
            let mut probe = Ui::new();
            probe.set_measure(Some(Box::new(EmbeddedFont)));
            let t: Vec<u16> = "( )".encode_utf16().collect();
            probe.run_width(&t, 0, 3, fs, 400.0)
        };
        if b[2] < unrounded - 1.0 / 256.0 {
            rounded_down += 1;
        }
        assert_eq!(b[3], 24.0, "font size {fs}: one line high (box {b:?}, text {own})");
        assert!(glyphs.iter().all(|g| g.y == glyphs[0].y), "font size {fs}: box {b:?} text width {unrounded}: painted on more than one line");
    }
    assert!(rounded_down > 0, "no font size gave a box rounded down by more than 1/256 px: the case is not exercised");
}

use lapis::ui::platform_text::{Backend, Shaped};
struct MonoBackend;
impl Backend for MonoBackend {
    fn font(&mut self, weight: u32) -> u32 {
        weight
    }
    fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> {
        Some([12.0, 4.0, 0.0])
    }
    fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
        Shaped {
            width: units.len() as f64 * 8.0,
            advances: vec![8.0; units.len()],
            glyphs: units.iter().map(|&u| u as u32).collect(),
            faces: vec![1; units.len()],
        }
    }
}
