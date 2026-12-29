use super::*;

#[test]
fn append_validates_dependencies_before_publishing() {
    let mut s = UiStyle::default();
    s.register(&[-2., 1., 640., 768., 1024., 1280., 1536., 1., 320., 0.]).unwrap();
    assert_eq!(s.add_calc(10., 0., 0., 0., 0.), 0);
    let mut batch = vec![-3., 1., 1., 0., 1., 1., -2., 1., 640., 768., 1024., 1280., 1536., 1., 320., 1.];
    batch.extend([2048., 0., 1., 256., 0., 0x8000_0001u32 as f64, 0.]);
    batch.extend(StyleProps {
        w_mode: U_CALC as u8, w: 1., animation: KF_BASE as u8, ..StyleProps::default()
    }.fields());
    assert_eq!(s.register(&batch), Err("invalid style keyframe index"));
    batch.extend([0., 1., 1., 6., 0., 1., 0., 1., 0., 0., 0., 0., 0.]);
    assert_eq!(s.register(&batch), Err("invalid style calc index"));
    assert_eq!((s.count(), s.kf_start(0)), (1, -1));
    assert_eq!(s.add_calc(20., 0., 0., 0., 0.), 1);
    batch[2] = 2.;
    s.register(&batch).unwrap();
    assert_eq!(s.records(1)[0].props.w, 1.);
    assert_eq!(s.calc_term(0, 0), 10.);
    assert_eq!(s.kf_start(0), 0);
    assert_ne!(s.hi_used() & H_STRUCT, 0);
    assert!(s.register(&batch).is_err()); // stale base
    assert_eq!(s.count(), 2);
}

#[test]
fn append_is_atomic_at_capacity() {
    let mut s = UiStyle::default();
    let mut base = vec![65534., 640., 768., 1024., 1280., 1536.];
    base.resize(65540, 0.);
    s.register(&base).unwrap();
    let mut batch = vec![-3., 65534., 0., 0., 0., 0., -2., 1., 640., 768., 1024., 1280., 1536., 0., 0.];
    batch.push(1.);
    assert_eq!(s.register(&batch), Err("short calc table"));
    assert_eq!(s.count(), 65534);
    batch.pop();
    s.register(&batch).unwrap();
    assert_eq!(s.count(), 65535);
    batch[1] += 1.;
    assert!(s.register(&batch).unwrap_err().contains("65535"));
    assert!(s.combine(&[1, 2]).is_err());
    assert_eq!(s.count(), 65535);
}

#[test]
fn palette_rows_follow_generation_and_record_order() {
    let mut data = vec![-4., 3., 640., 768., 1024., 1280., 1536., 0.];
    data.extend([0.; 46]);
    data[8] = 0x12345680u32 as f64;
    data[9] = 0xaabbccffu32 as f64;
    data.extend([0., 1., 1., 1., 204.]); // bg-bg/80
    data.extend([0.; 7]);
    data.extend(StyleProps { mask: B_BG, ..StyleProps::default() }.fields());
    data.extend([0.; 8]);
    data.extend(StyleProps { mask: B_BG, bg: 0x070809ff, ..StyleProps::default() }.fields());
    let mut ui = crate::ui::tree::Ui::default();
    ui.register_styles(&data).unwrap();
    let a = ui.create_element(1);
    let b = ui.create_element(1);
    for h in [a,b] { ui.set_style(h, 1); }
    assert_eq!(ui.style(a).bg, 0x12345666);
    ui.set_palette(a, Some(Palette::decode(&[0., 0xabcdef80u32 as f64, 0x010203ffu32 as f64]).unwrap()));
    assert_eq!(ui.style(a).bg, 0xabcdef66);
    ui.set_dark(true);
    assert_eq!(ui.style(a).bg, 0x010203cc);
    assert_eq!(ui.style(b).bg, 0xaabbcccc);
    let id = ui.combine_styles(&[1, 2]).unwrap();
    ui.set_style(a, id as i32);
    assert_eq!(ui.style(a).bg, 0x070809ff);
    ui.remove(a);
    let c = ui.create_element(1);
    // A palette for the removed `a` is refused by the UiCommit reader (segments/channel.rs stale_lease_and_palette_are_refused).
    ui.set_style(c, 1);
    assert_eq!(ui.style(c).bg, 0xaabbcccc);
    data[58] = 0xffffff as f64;
    assert!(ui.register_styles(&data).is_err());
    assert_eq!(ui.style(c).bg, 0xaabbcccc);
}

/// Plan S6.1 / S6.2 (b): a `-8` table carries the data-state value id as a ninth condition; `window-inactive:` is an environment bit.
#[test]
fn data_state_compares_by_value_and_window_inactive_is_an_environment_bit() {
    let width = |w: f64| StyleProps { mask: B_W, w_mode: 1, w, ..StyleProps::default() };
    // the 23-color palette (no extended-count prefix): 23 light/dark pairs
    let colors = 46;
    let mut data = vec![-8., 3., 640., 768., 1024., 1280., 1536., 0.];
    data.extend(std::iter::repeat_n(0., colors));
    data.extend([0., 2., 1.]);
    // StyleId 1: w 10; data-[state=<value 2>]: w 20
    data.extend([0., 0., 0., 0., 0., 0., 0., 0., 0., 0.]);
    data.extend(width(10.).fields());
    data.extend([0., 0., 0., 131072., 0., 0., 0., 0., 0., 2.]);
    data.extend(width(20.).fields());
    // StyleId 2: window-inactive: w 30
    data.extend([0., S_WINDOW_INACTIVE as f64, 0., 1048576.5, 0., 0., 0., 0., 0., 0.]);
    data.extend(width(30.).fields());
    let mut ui = crate::ui::tree::Ui::default();
    ui.register_styles(&data).unwrap();
    let a = ui.create_element(1);
    let b = ui.create_element(1);
    ui.set_style(a, 1);
    ui.set_style(b, 2);
    assert_eq!(ui.style(a).w, 10.);
    ui.set_data_state(a, 2);
    assert_eq!(ui.style(a).w, 20.);
    ui.set_data_state(a, 1);
    assert_eq!(ui.style(a).w, 10., "another value id: no match, no bit consumed");
    ui.set_data_state(a, 0);
    assert_eq!(ui.style(a).w, 10.);
    assert_eq!(ui.style(b).mask & B_W, 0);
    ui.set_window_inactive(true);
    assert_eq!(ui.style(b).w, 30.);
    assert_ne!(ui.state_of(ui.need(b)) & S_WINDOW_INACTIVE, 0);
    ui.set_window_inactive(false);
    assert_eq!(ui.style(b).mask & B_W, 0);
    // A bad ninth condition rejects the whole table.
    let at = 8 + colors + 3 + 1 + 8;
    data[at] = 0.5;
    assert_eq!(UiStyle::default().register(&data), Err("invalid data-state condition"));
}

#[test]
fn group_predicates_on_a_data_state_value() {
    let mut s = UiStyle::default();
    // -5: five numbers per predicate; group-data-[state=<value 3>] (kind 0, name bit 1, no own bits)
    s.register_groups(&[-5., 0., 1., 0., 0., 3.]);
    assert_eq!(s.group_out(0, 1, 0, 0, 3), 1 << GROUP_BIT0);
    assert_eq!(s.group_out(0, 1, 0, 0, 2), 0);
    assert_eq!(s.group_out(0, 1, 0, 0, 0), 0);
    // The four-number form still reads: no data-state value.
    s.register_groups(&[0., 1., S_HOVER as f64, 0.]);
    assert_eq!(s.group_out(0, 1, S_HOVER, 0, 3), 1 << GROUP_BIT0);
    assert_eq!(s.group_out(0, 1, 0, 0, 3), 0);
}

#[test]
fn extended_palette_reskins_in_place_and_only_rem_scales_with_text() {
    let mut data = vec![-4., 2., 640., 768., 1024., 1280., 1536., 0., -74.];
    data.extend([0.; 148]);
    let success = 30;
    data[9 + 2 * success] = 0x15803dffu32 as f64;
    data[10 + 2 * success] = 0x4ade80ffu32 as f64;
    data.extend([0., 1., 1., (success * 256 + 128) as f64]);
    data.extend([0.; 7]);
    data.extend(StyleProps {
        mask: B_BG | B_FONT | B_H, rem_m: B_FONT, font_size: 16., line_height: 24.,
        h: 32., h_mode: U_PX as u8, ..StyleProps::default()
    }.fields());
    let mut ui = crate::ui::tree::Ui::default();
    ui.register_styles(&data).unwrap();
    let node = ui.create_element(1);
    ui.set_style(node, 1);
    assert_eq!(ui.style(node).bg, 0x15803d80);
    ui.set_dark(true);
    assert_eq!(ui.style(node).bg, 0x4ade8080);
    ui.set_font_scale(2.);
    let style = ui.style(node);
    assert_eq!((style.font_size, style.line_height, style.h), (32., 48., 32.));
    ui.set_palette(node, Some(Palette::decode(&[-74., success as f64, 0., 0x12345680u32 as f64]).unwrap()));
    assert_eq!(ui.style(node).bg, 0x12345640);
}
