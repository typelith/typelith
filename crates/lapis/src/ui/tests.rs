use super::{extras::*, resolved::*, style::*};

fn table(records: Vec<Vec<(StyleCond, StyleProps)>>) -> UiStyle {
    // Field positions of the value table are also verified against compiler FIELDS by differential tests.
    let mut data = vec![records.len() as f64, 640.0, 768.0, 1024.0, 1280.0, 1536.0];
    data.extend(records.iter().map(|r| r.len() as f64));
    for rs in records {
        for (c, p) in rs {
            data.extend([
                c.req as f64,
                c.forbid as f64,
                c.rank,
                c.req2 as f64,
                c.forbid2 as f64,
            ]);
            data.extend(p.fields()[..123].iter().copied());
        }
    }
    let mut styles = UiStyle::default();
    styles.register(&data).unwrap();
    styles
}
fn cond(req: u32, rank: f64) -> StyleCond {
    StyleCond {
        phase: 0,
        req,
        rank,
        req_container: 0,
        forbid_container: 0,
        forbid: 0,
        req2: 0,
        forbid2: 0,
        state_eq: 0,
    }
}

#[test]
fn defaults_and_transition_expectations() {
    // Expected transition values.
    let ui = UiStyle::default();
    let mut p = StyleProps::reset();
    assert_eq!(
        (p.font_size, p.line_height, p.weight, p.opacity),
        (16.0, 24.0, 400, 1.0)
    );
    ui.apply_prop(&mut p, 63, 1, 15.0);
    ui.finish(&mut p);
    assert_eq!((p.transition, p.duration, p.ease), (15, 150, 3));
    assert_eq!(
        p.mask3 & (M_DUR_DEFAULT | M_EASE_DEFAULT),
        M_DUR_DEFAULT | M_EASE_DEFAULT
    );
    ui.apply_prop(&mut p, 64, 1, 299.5);
    ui.apply_prop(&mut p, 65, 1, 1.0);
    ui.finish(&mut p);
    assert_eq!((p.duration, p.ease, p.mask3), (300, 1, 0));
}

#[test]
fn compact_node_rows_allocate_relative_pads_only_when_used() {
    let mut ui = super::tree::Ui::default();
    let root = ui.create_element(1);
    let i = ui.index(root);
    assert_eq!(ui.memory_stat(0), 105);
    assert_eq!(ui.memory_stat(2), ui.memory_stat(6) * 105);

    ui.keep_pads(i, &[1.0, 2.0, 3.0, 4.0]);
    assert_eq!(ui.memory_stat(0), 121);
    assert_eq!(ui.memory_stat(2), ui.memory_stat(6) * 121);

    ui.create_element(1);
    assert_eq!(ui.memory_stat(2), ui.memory_stat(6) * 121);
    let peer = ui.create_element(1);
    ui.restyle(ui.index(peer));
    ui.set_palette(root, Some(crate::ui::style::Palette::decode(&[0., 1., 2.]).unwrap()));
    ui.set_palette(root, None);
    assert!(std::ptr::eq(ui.style(root), ui.style(peer)));
}

#[test]
fn a_touch_target_respects_its_own_clip_path() {
    let mut ui = super::tree::Ui::default();
    let target = StyleProps { mask4: T_TOUCHMIN, touch_min: 44., ..Default::default() };
    ui.register_styles(&super::tree::tests::capability_table(&[(0, 0, target)])).unwrap();
    let root = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, child, 0);
    ui.set_style(child, 1);
    for h in [root, child] {
        for size in [0, 1] { ui.set_style_value(h, size, 1, 44.); }
    }
    assert_eq!(ui.set_clip_path(child, Some("M0 0H22V44H0Z"), false), None);
    ui.layout(root, 44., 44.);
    let tree = super::hit_test::UiHitTree { ui: &ui, transport: None, root };
    assert_eq!(tree.pick(33., 22.), root);
    assert_eq!(tree.touch(33., 22.), root);
    assert_eq!(tree.touch(11., 22.), child);
}

#[test]
fn overflow_computed_axes() {
    let x_only = StyleProps { overflow_x: 2, ..StyleProps::default() };
    assert_ne!(super::hit_test::Node::styled(&x_only, 0, false, false).overflow, 0);
    let ui = UiStyle::default();
    for (x, y, expected) in [
        (0, 1, (1, 0)),
        (1, 0, (1, 0)),
        (1, 1, (1, 0)),
        (2, 2, (2, 0)),
        (2, 1, (1, 1)),
        (1, 2, (1, 2)),
        (2, 0, (1, 1)),
        (0, 0, (0, 0)),
    ] {
        let mut p = StyleProps::reset();
        p.overflow_x = x;
        p.overflow_y = y;
        ui.finish(&mut p);
        assert_eq!((p.overflow_y, p.overflow_x), expected);
    }
}
#[test]
fn ranked_merge_conditions_starting_and_combine() {
    let a = StyleProps {
        mask: B_W,
        w_mode: 1,
        w: 10.0,
        ..StyleProps::default()
    };
    let mut b = a.clone();
    b.w = 20.0;
    let mut c = a.clone();
    c.w = 30.0;
    let mut ui = table(vec![
        vec![],
        vec![(cond(0, 0.0), a), (cond(S_HOVER, 1.0), b)],
        vec![
            (cond(0, 1.0), c.clone()),
            (cond(0, STARTING_RANK), {
                c.w = 40.0;
                c
            }),
        ],
    ]);
    let id = ui.combine(&[1, 2]).unwrap();
    for state in [0, S_HOVER] {
        for starting in [false, true] {
            ui.starting_on(starting);
            let mut p = StyleProps::reset();
            ui.merge_all(&mut p, &[1, 2], state, 0);
            let mut q = StyleProps::reset();
            ui.merge_all(&mut q, &[id], state, 0);
            assert_eq!(p.content_key(), q.content_key());
            assert_eq!(p.w, if starting { 40.0 } else { 30.0 });
        }
    }
    assert!(ui.starting_used());
    let mut req = cond(S_HOVER, 0.0);
    req.forbid = S_DISABLED;
    req.req2 = H_CHECKED;
    req.forbid2 = H_EMPTY;
    let p = StyleProps {
        mask: B_W,
        w: 9.0,
        ..StyleProps::default()
    };
    let ui = table(vec![vec![], vec![(req, p)]]);
    for (lo, hi, yes) in [
        (S_HOVER, H_CHECKED, true),
        (0, H_CHECKED, false),
        (S_HOVER | S_DISABLED, H_CHECKED, false),
        (S_HOVER, H_CHECKED | H_EMPTY, false),
    ] {
        let mut d = StyleProps::reset();
        ui.merge_all(&mut d, &[0, 999, 1], lo, hi);
        assert_eq!(d.w, if yes { 9.0 } else { 0.0 });
    }
}
#[test]
fn masks_replacement_and_group_union() {
    let ui = UiStyle::default();
    let mut d = StyleProps::reset();
    d.rem_m = B_W | B_H;
    d.dpx_m = B_W;
    d.groups = 1;
    d.peers = 2;
    let s = StyleProps {
        mask: B_W,
        w_mode: 1,
        w: 7.0,
        mask2: C_GROUPS | C_PEERS,
        groups: 4,
        peers: 8,
        ..StyleProps::default()
    };
    ui.merge(&mut d, &s);
    assert_eq!((d.rem_m, d.dpx_m, d.groups, d.peers), (B_H, 0, 5, 10));
}
#[test]
fn group_peer_predicates_and_environment() {
    let mut ui = UiStyle::default();
    ui.register_groups(&[
        0.0,
        1.0,
        S_HOVER as f64,
        0.0,
        1.0,
        2.0,
        0.0,
        H_CHECKED as f64,
    ]);
    assert_eq!(ui.group_out(0, 1, S_HOVER, 0, 0), 1 << 8);
    assert_eq!(ui.group_out(1, 2, 0, H_CHECKED, 0), 1 << 9);
    assert_eq!(ui.group_out(0, 0, S_HOVER, 0, 0), 0);
    assert_eq!(ui.group_out(0, 2, S_HOVER, 0, 0), 0);
    assert!(ui.has_group_kind(1));
    assert!(!ui.has_group_kind(2));
    assert!(ui.set_env(S_DARK, S_DARK));
    assert!(!ui.set_env(S_DARK, S_DARK));
    assert!(ui.set_env2(H_MOTION_REDUCE, u32::MAX));
    assert_eq!(ui.env2(), H_MOTION_REDUCE);
    assert_eq!(ui.screen_bits(768.0), 3 << 6);
    ui.register(&[1.0, 1.0, 2.0, 3.0, 4.0, 5.0, 0.0]).unwrap();
    assert_eq!(ui.screen_bits(2.0), 3 << 6);
}
#[test]
fn units_inline_and_scale_clamping() {
    let mut ui = UiStyle::default();
    assert!(ui.set_font_scale(2.0));
    assert!(ui.set_screen_scale(2.0));
    let mut p = StyleProps::reset();
    p.mask = B_W | B_H;
    p.w_mode = 1;
    p.w = 16.0;
    p.h_mode = 1;
    p.h = 20.0;
    p.rem_m = B_W;
    p.dpx_m = B_H;
    ui.units(&mut p);
    assert_eq!((p.w, p.h, p.rem_m, p.dpx_m), (32.0, 10.0, 0, 0));
    let mut list = InlineStyle::default();
    list.set(17, 2, 10.0);
    list.set(0, 3, 2.0);
    list.set(34, 1, 2.0);
    ui.apply_inline(&mut p, &list, true);
    ui.finish(&mut p);
    ui.apply_inline(&mut p, &list, false);
    assert_eq!(
        (p.w, p.pad_t, p.pad_t_mode, p.rel),
        (64.0, 0.1, 2, REL_PAD as u8)
    );
    assert_eq!((p.overflow_y, p.overflow_x), (1, 1));
    assert!(ui.set_font_scale(f64::NAN));
    assert_eq!(ui.font_scale(), 1.0);
    ui.set_font_scale(f64::INFINITY);
    assert_eq!(ui.font_scale(), 3.0);
    ui.set_font_scale(-1.0);
    assert_eq!(ui.font_scale(), 0.5);
    assert!(ui.set_screen_scale(f64::NAN));
    assert_eq!(ui.screen_scale(), 1.0);
    assert!(ui.set_screen_scale(2.0));
    ui.set_screen_scale(0.0);
    assert_eq!(ui.screen_scale(), 1.0);
}
#[test]
fn calc_dedup_and_relative_flags() {
    let mut ui = UiStyle::default();
    let k = ui.add_calc(-64.0, 0.0, 0.0, 1.0, 0.0);
    assert_eq!(ui.add_calc(-64.0, 0.0, 0.0, 1.0, -0.0), k);
    let mut p = StyleProps::reset();
    p.h_mode = U_CALC as u8;
    p.h = k as f64;
    ui.units(&mut p);
    assert_eq!(p.rel, (REL_VP | REL_CALC) as u8);
    assert!(ui.vp_used());
    assert_eq!(ui.calc_term(999, 0), 0.0);
}
#[test]
fn inline_sorted_replacement_removal_shadow_and_font() {
    let mut list = InlineStyle::default();
    list.set(62, 1, 0.0);
    list.set(59, 1, 8.0);
    list.set(41, 1, 20.0);
    list.set(59, 1, 9.0);
    assert_eq!(
        list.items().iter().map(|i| i.prop).collect::<Vec<_>>(),
        vec![41, 59, 62]
    );
    assert_eq!(list.bytes_of(), 72);
    let mut ui = UiStyle::default();
    let mut p = StyleProps::reset();
    ui.apply_inline(&mut p, &list, false);
    assert_eq!(
        (p.font_size, p.line_height, p.shadow, p.shadow_y),
        (20.0, 30.0, 3, 9.0)
    );
    for prop in [59, 999, 62, 41] {
        list.remove(prop);
    }
    assert_eq!((list.count(), list.bytes_of()), (0, 0));
}
#[test]
fn decode_narrow_fields_and_float_bits() {
    let mut fields = vec![0.0; STYLE_FIELDS as usize];
    fields[1] = -1.0;
    fields[29] = 65537.0;
    fields[20] = -1.0;
    fields[94] = 0.1;
    fields[6] = -0.0;
    let p = StyleProps::decode(&fields);
    assert_eq!((p.display, p.weight, p.bg), (255, 1, u32::MAX));
    assert_eq!(p.delay, 0.1f32);
    assert_eq!(p.w.to_bits(), (-0.0f64).to_bits());
}
#[test]
fn register_replaces_calcs_keyframes_and_rejects_short_table() {
    let mut ui = UiStyle::default();
    let mut t = vec![
        1.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 1.0, 1.0, 2.0, 3.0, 4.0, 5.0, 1.0, 1.0,
        6.0, 0.0, 1.0,
    ];
    t.extend([0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
    ui.register(&t).unwrap();
    assert_eq!(ui.calc_term(0, 4), 5.0);
    assert_eq!(ui.kf_start(0), 0);
    assert_eq!(ui.kf_at(1), 6.0);
    assert_eq!(ui.kf_start(1), -1);
    assert_eq!(ui.kf_at(999), 0.0);
    assert!(ui.register(&[3.0]).is_err());
    assert_eq!(ui.count(), 1);
    ui.register(&t[..7]).unwrap();
    assert_eq!(ui.kf_start(0), -1);
    assert_eq!(ui.calc_term(0, 0), 0.0);
}
#[test]
fn resolved_content_is_bit_exact_and_inputs_flush_independently() {
    let mut cache = ResolvedStyles::new();
    let mut p = StyleProps::reset();
    assert_eq!(cache.intern(&p), DEFAULT_STYLE);
    p.w = -0.0;
    let minus = cache.intern(&p);
    assert_ne!(minus, DEFAULT_STYLE);
    p.w = f64::from_bits(0x7ff8000000000001);
    let nan = cache.intern(&p);
    assert_eq!(cache.intern(&p), nan);
    p.w = f64::from_bits(0x7ff8000000000002);
    assert_ne!(cache.intern(&p), nan);
    let key = [1, 2, 3];
    cache.put(key, minus);
    assert_eq!(cache.find(key), minus);
    cache.flush_inputs();
    assert_eq!(cache.find(key), 0);
    p.w = -0.0;
    assert_eq!(cache.intern(&p), minus);
}
#[test]
fn resolved_idle_hits_reactivation_sweep_and_reused_ids() {
    let mut c = ResolvedStyles::new();
    let mut p = StyleProps::reset();
    p.w = 1.0;
    let id = c.intern(&p);
    c.add_ref(id);
    c.put([1, 0, 0], id);
    c.release(id);
    assert_eq!(c.find([1, 0, 0]), id);
    assert_eq!(c.intern(&p), id);
    c.add_ref(id);
    c.sweep();
    assert_eq!(c.find([1, 0, 0]), id);
    c.release(id);
    c.sweep();
    assert_eq!(c.find([1, 0, 0]), 0);
    p.w = 2.0;
    assert_eq!(c.intern(&p), id);
    assert_eq!(c.find([1, 0, 0]), 0);
}
#[test]
fn resolved_batch_threshold_private_and_stable_storage() {
    let mut c = ResolvedStyles::new();
    let addr = c.props(DEFAULT_STYLE) as *const _ as usize;
    let mut p = StyleProps::reset();
    for i in 0..IDLE_MAX {
        p.w = (i + 1) as f64;
        let id = c.intern(&p);
        c.add_ref(id);
        c.put([i as u64, 0, 0], id);
        c.release(id);
    }
    assert_eq!(c.counts(0), 2);
    assert_eq!(c.counts(2), 0);
    assert_eq!(c.props(DEFAULT_STYLE) as *const _ as usize, addr);
    let private = c.new_private(DEFAULT_STYLE);
    assert!(c.is_private(private));
    c.private_props_mut(private).w = 99.0;
    assert_eq!(c.props(DEFAULT_STYLE).w, 0.0);
    assert_eq!(c.counts(1), 1);
    c.release(private);
    assert_eq!(c.counts(1), 0);
}
#[test]
fn extras_destroy_reuse_releases_owned_data() {
    let mut x = NodeExtras::new();
    let id = x.create();
    assert_eq!(id, 1);
    x.inline_mut(id).set(6, 1, 0.5);
    x.set_anchor(id, Anchor { handle: 10, ..Anchor::default() });
    assert!(x.inline_mem_bytes() > 0);
    x.destroy(id);
    assert_eq!(x.live_count(), 0);
    assert_eq!(x.inline_mem_bytes(), 0);
    assert_eq!(x.create(), id);
    assert_eq!(x.inline(id).count(), 0);
    assert_eq!(x.anchor(id), Anchor::default());
}

#[test]
fn input_hash_collisions_duplicates_and_growth() {
    let mut c = ResolvedStyles::new();
    let mut p = StyleProps::reset();
    p.w = 2.0;
    let id = c.intern(&p);
    c.add_ref(id);
    // The hash ignores the high word of k1; the full-key comparison must not.
    for i in 0..300 {
        c.put([7, (i as u64) << 32, 9], id);
    }
    for i in 0..300 {
        assert_eq!(c.find([7, (i as u64) << 32, 9]), id);
    }
    assert_eq!(c.find([7, 301 << 32, 9]), 0);
    c.put([7, 0, 9], DEFAULT_STYLE);
    assert_eq!(c.counts(2), 301);
    assert_eq!(c.find([7, 0, 9]), id);
    c.release(id);
    c.sweep();
    assert_eq!(c.counts(2), 1);
    assert_eq!(c.find([7, 0, 9]), DEFAULT_STYLE);
}
#[test]
fn mask4_round_trips_through_the_extended_table_and_merges() {
    // mask4 is the last record field and only extended tables (header -2) carry it; merging ORs it, and merge_text merges each family's fields.
    let a = StyleProps { mask4: 1 << 3, ..StyleProps::default() };
    let b = StyleProps { mask4: 1 << 30, ..StyleProps::default() };
    // Id 0 is the empty style
    let mut data = vec![-2.0, 3.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0, 1.0];
    for p in [a, b] {
        data.extend([0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        let fields = p.fields();
        assert_eq!(StyleProps::decode(&fields).mask4, p.mask4);
        data.extend(fields.iter().copied());
    }
    let mut ui = UiStyle::default();
    ui.register(&data).unwrap();
    let mut d = StyleProps::reset();
    ui.merge_all(&mut d, &[1, 2], 0, 0);
    assert_eq!(d.mask4, (1 << 3) | (1 << 30));
    let id = ui.combine(&[1, 2]).unwrap();
    let mut q = StyleProps::reset();
    ui.merge_all(&mut q, &[id], 0, 0);
    assert_eq!(q.mask4, d.mask4);
}

#[test]
fn default_focus_ring_only_when_focus_visible_and_unstyled() {
    // The host default focus ring (2 px outline, offset 2, the focusRing color) appears in the
    // focus-visible state only, and any author outline width or ring (including an explicit outline-none) turns it off.
    let mut ui = UiStyle::default();
    let mut d = StyleProps::reset();
    ui.default_focus_ring(&mut d, S_FOCUS);
    assert_eq!(d.mask2 & C_OUTLINEW, 0, "focus without focus-visible: no ring");
    ui.default_focus_ring(&mut d, S_FOCUS | S_FOCUS_VISIBLE);
    assert_eq!((d.outline_w, d.outline_offset, d.outline_color), (2.0, 2.0, FOCUS_RING_DEFAULT[0]));
    // outline-none (written 0) keeps it off
    let mut none = StyleProps::reset();
    none.outline_w = 0.0;
    none.mask2 |= C_OUTLINEW;
    ui.default_focus_ring(&mut none, S_FOCUS_VISIBLE);
    assert_eq!(none.outline_w, 0.0);
    // an author ring keeps the outline off
    let mut ring = StyleProps::reset();
    ring.ring_w = 3.0;
    ring.mask2 |= C_RINGW;
    ui.default_focus_ring(&mut ring, S_FOCUS_VISIBLE);
    assert_eq!(ring.mask2 & C_OUTLINEW, 0);
    // an author outline color alone: default width and offset in that color
    let mut colored = StyleProps::reset();
    colored.outline_color = 0x22c5_5eff;
    colored.mask |= B_OUTLINECOLOR;
    ui.default_focus_ring(&mut colored, S_FOCUS_VISIBLE);
    assert_eq!((colored.outline_w, colored.outline_offset, colored.outline_color), (2.0, 2.0, 0x22c5_5eff));
    // the theme token, light and dark
    assert!(ui.set_focus_ring(0x1111_11ff, 0x2222_22ff));
    assert!(!ui.set_focus_ring(0x1111_11ff, 0x2222_22ff));
    let mut light = StyleProps::reset();
    ui.default_focus_ring(&mut light, S_FOCUS_VISIBLE);
    assert_eq!(light.outline_color, 0x1111_11ff);
    ui.set_env(S_DARK, S_DARK);
    let mut dark = StyleProps::reset();
    ui.default_focus_ring(&mut dark, S_FOCUS_VISIBLE);
    assert_eq!(dark.outline_color, 0x2222_22ff);
}
