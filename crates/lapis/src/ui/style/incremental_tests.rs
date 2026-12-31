use super::test_tables::{class_table, palette_at, style_table};
use super::*;

/// What a session publishes later: the numbers of styles, calcs, keyframes, attribute and group predicates, and a table without the empty style.
fn append(base: [f64; 5], mut table: Vec<f64>) -> Vec<f64> {
    table[0] -= 1.;
    table.remove(palette_at(table[6] as usize) + 2 * COLOR_COUNT);
    [&[-3.], &base[..], &table].concat()
}
/// The record that is `count` record counts behind the palette of a table without container sizes.
fn record_at(count: usize) -> usize {
    palette_at(0) + 2 * COLOR_COUNT + count
}

#[test]
fn append_validates_dependencies_before_publishing() {
    let mut s = UiStyle::default();
    s.register(&style_table(&[320.], &[])).unwrap();
    assert_eq!(s.add_calc(10., 0., 0., 0., 0.), 0);
    let cond = StyleCond { req: 2048, rank: 1., req2: 256, req_container: 0x8000_0001, ..StyleCond::default() };
    let props = StyleProps { w_mode: U_CALC as u8, w: 1., animation: KF_BASE as u8, ..StyleProps::default() };
    let mut batch = append([1., 1., 0., 1., 1.], style_table(&[320.], &[vec![(cond, props)]]));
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
    s.register(&style_table(&[], &vec![vec![]; 65533])).unwrap();
    let mut batch = append([65534., 0., 0., 0., 0.], style_table(&[], &[vec![]]));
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
    let red = StyleProps { mask: B_BG, bg: 0x070809ff, ..StyleProps::default() };
    let mut data = class_table(&[StyleProps { mask: B_BG, ..StyleProps::default() }, red]);
    data[palette_at(0)] = 0x12345680u32 as f64;
    data[palette_at(0) + 1] = 0xaabbccffu32 as f64;
    let at = record_at(3);
    data.splice(at..=at, [1., 204.]); // bg-bg/80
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
    data[at + 1] = 0xffffff as f64;
    assert!(ui.register_styles(&data).is_err());
    assert_eq!(ui.style(c).bg, 0xaabbcccc);
}

#[test]
fn data_state_compares_by_value_and_window_inactive_is_an_environment_bit() {
    let width = |w: f64| StyleProps { mask: B_W, w_mode: 1, w, ..StyleProps::default() };
    let cond = StyleCond::default;
    let mut data = style_table(&[], &[
        // data-[state=<value 2>]: w 20
        vec![(cond(), width(10.)), (StyleCond { rank: 131072., state_eq: 2, ..cond() }, width(20.))],
        // window-inactive: w 30
        vec![(StyleCond { req: S_WINDOW_INACTIVE, rank: 1048576.5, ..cond() }, width(30.))],
    ]);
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
    // A bad ninth condition, behind the number of references and eight others, rejects the whole table.
    data[record_at(3) + 1 + 8] = 0.5;
    assert_eq!(UiStyle::default().register(&data), Err("invalid data-state condition"));
}

#[test]
fn group_predicates_on_a_data_state_value() {
    let mut s = UiStyle::default();
    // group-data-[state=<value 3>] (kind 0, name bit 1, no own bits)
    s.register_groups(&[0., 1., 0., 0., 3.]);
    assert_eq!(s.group_out(0, 1, 0, 0, 3), 1 << GROUP_BIT0);
    assert_eq!(s.group_out(0, 1, 0, 0, 2), 0);
    assert_eq!(s.group_out(0, 1, 0, 0, 0), 0);
    // group-hover: no data-state value
    s.register_groups(&[0., 1., S_HOVER as f64, 0., 0.]);
    assert_eq!(s.group_out(0, 1, S_HOVER, 0, 3), 1 << GROUP_BIT0);
    assert_eq!(s.group_out(0, 1, 0, 0, 3), 0);
}

#[test]
fn palette_reskins_in_place_and_only_rem_scales_with_text() {
    let mut data = class_table(&[StyleProps {
        mask: B_BG | B_FONT | B_H, rem_m: B_FONT, font_size: 16., line_height: 24.,
        h: 32., h_mode: U_PX as u8, ..StyleProps::default()
    }]);
    let success = 30;
    data[palette_at(0) + 2 * success] = 0x15803dffu32 as f64;
    data[palette_at(0) + 2 * success + 1] = 0x4ade80ffu32 as f64;
    let at = record_at(2);
    data.splice(at..=at, [1., (success * 256 + 128) as f64]);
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
    ui.set_palette(node, Some(Palette::decode(&[success as f64, 0., 0x12345680u32 as f64]).unwrap()));
    assert_eq!(ui.style(node).bg, 0x12345640);
}
