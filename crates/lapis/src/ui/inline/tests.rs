//! Inline text unit tests (reference fonts): the paragraph model, the no-change proof (a `Text` owner lays out exactly
//! as the block-with-a-text-run it replaced), line boxes with mixed sizes and `vertical-align`, forced breaks, white-space
//! across spans, fragment hit testing and the `SetInlinePaint` records.
use super::paint::UNDERLINE_OFFSET_AUTO;
use super::*;
use crate::ui::producer::Producer;
use crate::ui::scene::Command;
use crate::ui::style::test_tables::class_table;
use crate::wire::{InlineLineStyle, InlineShapeKind};

fn ui_with(styles: &[StyleProps]) -> Ui {
    let mut ui = Ui::default();
    ui.set_measure(Some(Box::new(EmbeddedFont)));
    if !styles.is_empty() {
        ui.register_styles(&class_table(styles)).unwrap();
    }
    ui
}

fn el(ui: &mut Ui, kind: i32, parent: i64, style: i32) -> i64 {
    let c = ui.create_element(kind);
    if style != 0 {
        ui.set_style(c, style);
    }
    if parent != 0 {
        ui.insert(parent, c, 0);
    }
    c
}

fn txt(ui: &mut Ui, parent: i64, s: &str) -> i64 {
    let t = ui.create_text(s.encode_utf16().collect::<Vec<_>>());
    ui.insert(parent, t, 0);
    t
}

fn sizes(fs: f64, lh: f64) -> StyleProps {
    StyleProps { mask: B_FONT, font_size: fs, line_height: lh, ..StyleProps::default() }
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

#[test]
fn shared_line_cursor_matches_fresh_breaks() {
    use crate::ui::text_layout::SEG_UNITS;
    let mut ui = ui_with(&[]);
    let wrap = OW_BREAK_WORD << OWRAP_SHIFT;
    let modes = [
        0, wrap, OW_ANYWHERE << OWRAP_SHIFT, WB_BREAK_ALL << WBREAK_SHIFT,
        wrap | (WB_KEEP_ALL << WBREAK_SHIFT), wrap | (PRE_WRAP << PRE_SHIFT),
        wrap | tracking_key(0.025) as u32, wrap | tracking_key(-0.025) as u32,
    ];
    for prefix in ["", "  ab  ", "你（好）", "\r\n\r\n", "🇨🇳👩‍💻", "e\u{301}  中 "] {
        for tail in ["  ", " 你好，世界", "\r\n  x\ry\n", "👍🏽z", " ab  abcdefgh", "𠀀。"] {
            let raw: Vec<_> = format!("{prefix}abcdefghijkl{tail}").encode_utf16().collect();
            for mode in modes {
                let fk = (400 | mode) as f64;
                let t = display_text(&raw, fk).into_owned();
                let n = t.len();
                let para = Para {
                    owner: 1, units: t, fk, rich: true, items: vec![], boxes: vec![], atoms: vec![],
                    opens: vec![0.; n + 1], closes: vec![0.; n + 2],
                    runs: vec![Run { s: 0, e: n as u32, fs: 16.0, fk }],
                };
                for w in [5.0, 30.0, 70.0] {
                    SEG_UNITS.set(0);
                    let lines = para.break_lines(&mut ui, &AtomSizes::default(), w, false);
                    assert!(SEG_UNITS.get() <= n, "scanned {} units for length {n}", SEG_UNITS.get());
                    let count = lines.len();
                    let (mut start, mut widest) = (0, 0.0_f64);
                    for (s, end, next, width) in lines {
                        let line = ui.next_line(&para.units, start, w.into(), 16.0, fk);
                        assert_eq!((s, end, next, width), (start, line.end, line.next, line.width as f32), "{raw:?} {w} {mode}");
                        widest = widest.max(line.width);
                        start = line.next;
                    }
                    assert_eq!(start as usize, n);
                    assert_eq!(ui.text_lines(&para.units, w.into(), 16.0, fk), [count as f64, widest]);
                }
            }
        }
    }
}

#[test]
fn narrow_textarea_wraps_and_hits_whole_graphemes() {
    let mut ui = ui_with(&[]);
    let root = el(&mut ui, 1, 0, 0);
    let area = el(&mut ui, K_TEXTAREA as i32, root, 0);
    let value = "👩‍💻🇨🇳👍🏽e\u{301}👩\u{fe0f}‍👩‍👧中\u{1ab0}";
    let text = txt(&mut ui, area, value);
    ui.set_field_text(area, units(value)).unwrap();
    ui.set_style_value(area, 0, 1, 1.0);
    ui.layout(root, 400.0, 400.0);
    let (g, t) = ui.text_geometry(text).unwrap();
    let bounds = lapis_edit::seg::grapheme_boundaries(&t);
    let emoji = &t[..5];
    let full = ui.run_width(emoji, 0, 5, 16.0, 400.0);
    for mode in [OW_ANYWHERE << OWRAP_SHIFT, WB_BREAK_ALL << WBREAK_SHIFT] {
        let fk = (400 | mode) as f64;
        assert_eq!(ui.next_line(emoji, 0, 1.0, 16.0, fk).end, 5);
        assert_eq!(ui.text_min_content(emoji, 16.0, fk), full);
    }
    let lines = &g.paragraphs[0].lines;
    assert_eq!(lines.len(), bounds.len() - 1);
    for (line, pair) in lines.iter().zip(bounds.windows(2)) {
        assert_eq!([line.start, line.end], [pair[0], pair[1]]);
        let y = g.content.y + line.top + line.height / 2.0;
        for x in -1..=line.width.ceil() as i32 + 1 {
            let off = g.closest_position(g.content.x + x as f32, y).0;
            assert!(pair.contains(&off), "{off} inside {pair:?}");
        }
    }
}

/// Boxes of a subtree in document order: [x, y, w, h, extent w, extent h].
fn boxes(ui: &Ui, h: i64) -> Vec<[f64; 6]> {
    let mut out = vec![];
    let mut stack = vec![h];
    while let Some(n) = stack.pop() {
        let b = ui.node_box(n);
        let e = ui.extent(n);
        out.push([b[0], b[1], b[2], b[3], e[0], e[1]]);
        let mut kids = vec![];
        let mut c = ui.first_child(n);
        while c != 0 {
            kids.push(c);
            c = ui.next_sibling(c);
        }
        stack.extend(kids.into_iter().rev());
    }
    out
}

/// A `Text` whose children are text nodes is now a paragraph leaf; every box (the owner, its text nodes, the
/// siblings around it) equals what the block layout gave the same tree with a `View` in its place.
#[test]
fn r0_uniform_paragraph_lays_out_exactly_like_the_block_with_a_text_run() {
    let pad = StyleProps { mask: B_PADT | B_PADR | B_PADB | B_PADL, pad_t: 3.0, pad_r: 5.0, pad_b: 7.0, pad_l: 11.0, ..StyleProps::default() };
    let row = StyleProps { mask: B_DISPLAY | B_ALIGN, display: 1, align: ALIGN_BASELINE as u8, ..StyleProps::default() };
    let w60 = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 60.0, ..StyleProps::default() };
    let center = StyleProps { mask4: T_TEXTALIGN, text_align: 1, ..StyleProps::default() };
    let clamp = StyleProps { mask4: T_LINECLAMP, line_clamp: 2, ..StyleProps::default() };
    let nowrap = StyleProps { mask2: C_WS, whitespace: 1, ..StyleProps::default() };
    let big = sizes(24.0, 32.0);
    let h10 = StyleProps { mask: B_H, h_mode: SIZE_FIXED as u8, h: 10.0, ..StyleProps::default() };
    let styles = [pad, row, w60, center, clamp, nowrap, big, h10];
    let texts = ["", "short", "two words that wrap across several lines", "a\u{3000}中文的段落，避头尾。", "x  y \t z"];
    for kind_text in [K_TEXT_EL as i32, 1] {
        let _ = kind_text;
    }
    let build = |owner_kind: i32| -> Vec<Vec<[f64; 6]>> {
        let mut all = vec![];
        for &t in &texts {
            for style in 0..=styles.len() as i32 {
                for parent_row in [false, true] {
                    let mut ui = ui_with(&styles);
                    let root = el(&mut ui, 1, 0, 0);
                    let parent = el(&mut ui, 1, root, if parent_row { 2 } else { 0 });
                    let before = el(&mut ui, 1, parent, 3);
                    let _ = before;
                    let owner = el(&mut ui, owner_kind, parent, style);
                    if !t.is_empty() {
                        txt(&mut ui, owner, t);
                        // a second text node: one inline run
                        txt(&mut ui, owner, " tail");
                    }
                    let _after = el(&mut ui, 1, parent, 1);
                    ui.layout(root, 200.0, 300.0);
                    all.push(boxes(&ui, root));
                }
            }
        }
        all
    };
    let para = build(K_TEXT_EL as i32);
    let block = build(1);
    assert_eq!(para.len(), block.len());
    for (k, (a, b)) in para.iter().zip(&block).enumerate() {
        assert_eq!(a, b, "case {k}: paragraph leaf vs block + text run");
    }
}

#[test]
fn flatten_collapses_white_space_across_spans() {
    let mut ui = ui_with(&[]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    let a = txt(&mut ui, p, "你好 ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 0);
    let b = txt(&mut ui, s, " 世界  x ");
    let c = txt(&mut ui, p, "  next");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().expect("a rich paragraph");
    assert_eq!(String::from_utf16_lossy(&pl.units), "你好 世界 x next");
    let items: Vec<Item> = pl.items.clone();
    let [ia, ib, ic] = [a, b, c].map(|h| ui.index(h));
    assert_eq!(items[0], Item::Text { node: ia, s: 0, e: 3, bx: 0 });
    assert_eq!(items[1], Item::Open(1));
    assert_eq!(items[2], Item::Text { node: ib, s: 3, e: 8, bx: 1 });
    assert_eq!(items[3], Item::Close(1));
    assert_eq!(items[4], Item::Text { node: ic, s: 8, e: 12, bx: 0 });
    assert_eq!(pl.lines.len(), 1);
    assert_eq!(ui.rich_owner(ib), ui.index(p));
    assert_eq!(ui.rich_owner(ui.index(s)), ui.index(p));
}

#[test]
fn a_color_only_span_breaks_and_measures_like_one_text_run() {
    let red = StyleProps { mask: B_COLOR, color: 0xff0000ff, ..StyleProps::default() };
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 90.0, ..StyleProps::default() };
    let mut ui = ui_with(&[red, w]);
    let root = el(&mut ui, 1, 0, 0);
    let rich = el(&mut ui, K_TEXT_EL as i32, root, 2);
    txt(&mut ui, rich, "alpha beta ");
    let s = el(&mut ui, K_TEXT_EL as i32, rich, 1);
    txt(&mut ui, s, "gamma");
    txt(&mut ui, rich, " delta epsilon");
    let plain = el(&mut ui, K_TEXT_EL as i32, root, 2);
    txt(&mut ui, plain, "alpha beta gamma delta epsilon");
    ui.layout(root, 400.0, 400.0);
    assert_eq!(ui.node_box(rich)[2..], ui.node_box(plain)[2..]);
    let pl = ui.paras.get(&ui.index(rich)).cloned().unwrap();
    let t = units("alpha beta gamma delta epsilon");
    let [fs, _, fk] = ui.font_key(ui.first_child(plain));
    // every piece starts where the single run puts that offset on its line
    for p in &pl.pieces {
        let l = pl.lines[p.line as usize];
        let x = ui.run_width(&t, l.start, p.s, fs, fk);
        assert!((f64::from(p.x) - x).abs() < 1e-9, "piece {p:?} at {x}");
    }
    assert!(pl.lines.len() >= 2);
}

#[test]
fn mixed_sizes_grow_the_line_box_and_share_the_baseline() {
    let big = sizes(32.0, 40.0);
    let mut ui = ui_with(&[big]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    txt(&mut ui, p, "small ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    txt(&mut ui, s, "BIG");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let l = pl.lines[0];
    // root strut: 16 / 24; the span: 32 / 40 centred on its own font — the line grows to hold both
    let [a0, d0] = ui.font_metrics(16.0, 400.0);
    let [a1, d1] = ui.font_metrics(32.0, 400.0);
    let base0 = (24.0 - (a0 + d0)) / 2.0 + a0;
    let top_span = -a1 - (40.0 - (a1 + d1)) / 2.0;
    let bot_span = d1 + (40.0 - (a1 + d1)) / 2.0;
    let top = (-base0).min(top_span);
    let bot = (24.0 - base0).max(bot_span);
    assert!((f64::from(l.height) - (bot - top)).abs() < 1e-9);
    assert!((f64::from(l.base) - (-top)).abs() < 1e-9);
    // all pieces sit on the same baseline
    assert!(pl.pieces.iter().all(|p| p.y == l.top + l.base));
    assert_eq!(ui.node_box(p)[3], crate::ui::taffy::q(l.height) as f64);
}

#[test]
fn vertical_align_shifts_against_the_parent_baseline() {
    let va = |v: u8, len: f32| StyleProps { mask4: T_VERTICALALIGN, vertical_align: v, vertical_align_len: len, ..StyleProps::default() };
    let styles = [va(VA_SUPER, 0.0), va(VA_SUB, 0.0), va(VA_LEN, 5.0), va(VA_TOP, 0.0), va(VA_BOTTOM, 0.0), va(VA_MIDDLE, 0.0), va(VA_TEXT_TOP, 0.0), va(VA_TEXT_BOTTOM, 0.0)];
    for (k, expect) in [(1, -(16.0 / 3.0 + 1.0)), (2, 16.0 / 5.0 + 1.0), (3, -5.0)] {
        let mut ui = ui_with(&styles);
        let root = el(&mut ui, 1, 0, 0);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
        txt(&mut ui, p, "H");
        let s = el(&mut ui, K_TEXT_EL as i32, p, k);
        txt(&mut ui, s, "2");
        ui.layout(root, 400.0, 400.0);
        let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
        let (y0, y1) = (pl.pieces[0].y, pl.pieces[1].y);
        // Check the relative shift before adding the baseline. Subtraction of two
        // rounded absolute positions cannot recover the low bits of a fractional shift.
        let para = ui.flatten_para(ui.index(p), pl.boxes[0].fid, &|_, _| Edges::default());
        let span = &para.boxes[1];
        assert_eq!(para.shift_of(0, span.valign, span.valign_len, span.asc, span.desc, span.half_leading()), expect);
        assert_eq!(y1, y0 + expect, "style {k}");
        // a raised box grows the line above; a lowered one below
        assert!(pl.lines[0].height > 24.0 || expect == 0.0);
    }
    // top / bottom: the box's top at the line top / its bottom at the line bottom
    for k in [4, 5] {
        let mut ui = ui_with(&[styles[0].clone(), styles[1].clone(), styles[2].clone(), styles[3].clone(), styles[4].clone(), sizes(10.0, 10.0)]);
        let root = el(&mut ui, 1, 0, 0);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
        txt(&mut ui, p, "H");
        let s = el(&mut ui, K_TEXT_EL as i32, p, k);
        let inner = el(&mut ui, K_TEXT_EL as i32, s, 6);
        txt(&mut ui, inner, "x");
        ui.layout(root, 400.0, 400.0);
        let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
        let l = pl.lines[0];
        assert_eq!(l.height, 24.0);
        // the aligned group is the span (16 / 24, the tallest) with the inner box on its baseline
        let b = pl.boxes.iter().find(|b| b.node == ui.index(s)).unwrap();
        let hl = (24.0 - (b.asc + b.desc)) / 2.0;
        let y = pl.pieces[1].y;
        if k == 4 {
            assert!((y - b.asc - hl - l.top).abs() < 1e-9);
        } else {
            assert!((y + b.desc + hl - (l.top + l.height)).abs() < 1e-9);
        }
    }
    // middle, text-top, text-bottom: finite and on the line
    for k in [6, 7, 8] {
        let mut ui = ui_with(&styles);
        let root = el(&mut ui, 1, 0, 0);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
        txt(&mut ui, p, "H");
        let s = el(&mut ui, K_TEXT_EL as i32, p, k);
        txt(&mut ui, s, "x");
        ui.layout(root, 400.0, 400.0);
        let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
        assert!(pl.pieces[1].y.is_finite());
    }
}

#[test]
fn edges_take_part_in_layout_and_backgrounds_slice_across_lines() {
    let chip = StyleProps {
        mask: B_PADL | B_PADR | B_PADT | B_MARL | B_BG | B_RADIUS,
        pad_l: 4.0,
        pad_r: 6.0,
        pad_t: 2.0,
        mar_l: 3.0,
        bg: 0xffee00ff,
        radius: 5.0,
        ..StyleProps::default()
    };
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 70.0, ..StyleProps::default() };
    let cells = StyleProps { mask: B_BG, bg: 0xffee00ff, mask4: T_FONTVARIANTNUMERIC, font_variant_numeric: 6, ..StyleProps::default() };
    let mut ui = ui_with(&[chip, w, cells]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 2);
    txt(&mut ui, p, "ab ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    txt(&mut ui, s, "cd efgh ijkl");
    txt(&mut ui, p, " z");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let [fs, _, fk] = [16.0, 24.0, 400.0];
    let w_ab = ui.run_width(&units("ab "), 0, 3, fs, fk);
    let cd = pl.pieces.iter().find(|q| q.node == ui.index(ui.first_child(s))).unwrap();
    assert!((f64::from(cd.x) - (w_ab + 3.0 + 4.0)).abs() < 1e-9, "margin + padding before the span's text");
    let frags: Vec<&Frag> = pl.frags.iter().filter(|f| f.node == ui.index(s)).collect();
    assert!(frags.len() >= 2, "the span wraps");
    assert!(frags[0].first && !frags[0].last);
    assert!(!frags.last().unwrap().first && frags.last().unwrap().last);
    assert!((f64::from(frags[0].x0) - (w_ab + 3.0)).abs() < 1e-9, "the background starts after the margin");
    // SetInlinePaint: one rect per line, corners only on the outer ends, padding-top in the rect
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let shapes: Vec<_> = frame
        .commands
        .iter()
        .filter_map(|c| match c {
            Command::InlinePaint(r, v) if r.id == crate::ui::scene::group_id(s as u32) => Some(v.clone()),
            _ => None,
        })
        .next()
        .expect("the span's SetInlinePaint");
    assert_eq!(shapes.len(), frags.len());
    assert!(shapes.iter().all(|r| r.kind == InlineShapeKind::Rect && r.color == 0xffee00ff));
    assert_eq!((shapes[0].a, shapes[0].b, shapes[0].d), (5.0, 0.0, 5.0));
    assert_eq!((shapes.last().unwrap().a, shapes.last().unwrap().b, shapes.last().unwrap().c), (0.0, 5.0, 5.0));
    let f = frags[0];
    assert!(((shapes[0].y as f64) - (f64::from(f.top) - 2.0)).abs() < 1e-4);
    // in cells the ground is as high as the line, and stands on whole pixels
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    let span = el(&mut ui, K_TEXT_EL as i32, p, 3);
    txt(&mut ui, span, "ab");
    ui.layout(root, 400.0, 400.0);
    let ground = Producer::new(root).generate(&mut ui).commands.iter().find_map(|c| match c {
        Command::InlinePaint(r, v) if r.id == crate::ui::scene::group_id(span as u32) => Some(v[0]),
        _ => None,
    }).expect("its ground");
    assert_eq!((ground.kind, ground.y, ground.h), (InlineShapeKind::Cells, 0.0, 24.0));
    // the span itself sends no SetPaint (its box is the paragraph's content box)
    assert!(!frame.commands.iter().any(|c| matches!(c, Command::Paint(r) if r.id == crate::ui::scene::group_id(s as u32))));
}

#[test]
fn decorations_are_drawn_by_the_declaring_element() {
    let under = StyleProps {
        mask4: T_TEXTDECORATION | T_TEXTDECORATIONCOLOR | T_TEXTDECORATIONSTYLE | T_TEXTDECORATIONTHICKNESS | T_TEXTUNDERLINEOFFSET,
        text_decoration: 1,
        text_decoration_color: 0x00ff00ff,
        text_decoration_style: InlineLineStyle::Dashed as u8,
        text_decoration_thickness: 2.0,
        text_underline_offset: 4.0,
        ..StyleProps::default()
    };
    let red = StyleProps { mask: B_COLOR, color: 0xff0000ff, mask4: T_TEXTDECORATION, text_decoration: 0, ..StyleProps::default() };
    let owner_under = StyleProps { mask4: T_TEXTDECORATION | T_TEXTUNDERLINEOFFSET, text_decoration: 2, text_underline_offset: UNDERLINE_OFFSET_AUTO, ..StyleProps::default() };
    let mut ui = ui_with(&[under, red, owner_under]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 3);
    txt(&mut ui, p, "one ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    txt(&mut ui, s, "two ");
    // a descendant's color and no-underline change nothing of the ancestor's line (CSS)
    let inner = el(&mut ui, K_TEXT_EL as i32, s, 2);
    txt(&mut ui, inner, "three");
    ui.layout(root, 400.0, 400.0);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let paint_of = |h: i64| {
        frame.commands.iter().find_map(|c| match c {
            Command::InlinePaint(r, v) if r.id == crate::ui::scene::group_id(h as u32) => Some(v.clone()),
            _ => None,
        })
    };
    let span = paint_of(s).expect("the span declares an underline");
    assert_eq!(span.len(), 1, "one line across its own text and its descendant's");
    let l = span[0];
    assert_eq!((l.kind, l.color, l.h, l.a as u32), (InlineShapeKind::Line, 0x00ff00ff, 2.0, InlineLineStyle::Dashed));
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let pieces: Vec<&Piece> = pl.pieces.iter().filter(|q| q.bx >= 1).collect();
    let x1 = pieces.iter().fold(0.0f64, |m, q| m.max(f64::from(q.x + q.w)));
    assert!(((l.x + l.w) as f64 - x1).abs() < 1e-4);
    assert!(((l.y as f64) - (f64::from(pieces[0].y) + 4.0)).abs() < 1e-4, "underline-offset from the baseline");
    // the owner's line-through spans the whole line, in the owner's text color, offset by the content origin
    let own = paint_of(p).expect("the owner declares a line-through");
    assert_eq!(own.len(), 1);
    assert_eq!(own[0].color, 0x000000ff);
    assert!(paint_of(inner).is_none(), "no-underline does not draw anything");
    // glyph records carry no decoration bits in a rich paragraph
    assert!(frame.commands.iter().all(|c| !matches!(c, Command::Glyphs(g, _) if g.font & 0xe00 != 0)));
}

#[test]
fn hit_testing_picks_the_fragment_under_the_point() {
    let big = sizes(32.0, 40.0);
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 80.0, ..StyleProps::default() };
    let mut ui = ui_with(&[big, w]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 2);
    let a = txt(&mut ui, p, "aa ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    let b = txt(&mut ui, s, "BB CC");
    txt(&mut ui, p, " dd");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let hit = |ui: &mut Ui, x: f32, y: f32| ui.hit_test(root, x.into(), y.into());
    let pa = pl.pieces.iter().find(|q| q.node == ui.index(a)).copied().unwrap();
    assert_eq!(hit(&mut ui, pa.x + 1.0, pa.y - 1.0), a);
    // both lines of the span's text hit its text node; the padding-free gap between lines hits the owner
    let ib = ui.index(b);
    for q in pl.pieces.iter().filter(|q| q.node == ib) {
        assert_eq!(hit(&mut ui, q.x + 1.0, q.y - 1.0), b, "{q:?}");
    }
    let tree = crate::ui::hit_test::UiHitTree { ui: &ui, transport: None, root };
    for q in pl.pieces.iter().filter(|q| q.node == ui.index(b)) {
        assert_eq!(tree.pick(f64::from(q.x) + 1.0, f64::from(q.y) - 1.0), b);
    }
    // to the right of a short line: the owner, not the last text node
    let l0 = pl.lines[0];
    assert_eq!(hit(&mut ui, 79.0, l0.top + l0.base - 1.0), p);
    ui.set_hit_mode(s, 2);
    let q = pl.pieces.iter().find(|q| q.node == ib).unwrap();
    assert_eq!(hit(&mut ui, q.x + 1.0, q.y - 1.0), p);
}

#[test]
fn line_clamp_truncates_with_the_owners_ellipsis() {
    let clamp = StyleProps { mask4: T_LINECLAMP, line_clamp: 1, mask: B_W, w_mode: SIZE_FIXED as u8, w: 60.0, ..StyleProps::default() };
    let bold = StyleProps { mask: B_WEIGHT, weight: 700, ..StyleProps::default() };
    let mut ui = ui_with(&[clamp, bold]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "one ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 2);
    txt(&mut ui, s, "two three four five");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(pl.lines.len(), 1);
    let [x, _] = pl.ellipsis.expect("an ellipsis");
    let last = pl.pieces.iter().fold(0.0f64, |m, q| m.max(f64::from(q.x + q.w)));
    assert!((f64::from(x) - last).abs() < 1e-9);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let g = frame
        .commands
        .iter()
        .find_map(|c| match c {
            Command::Glyphs(g, v) if g.id == crate::ui::scene::group_id(p as u32) => Some((g.font, v.len())),
            _ => None,
        })
        .expect("the owner draws the ellipsis");
    assert_eq!(g, (0, 3), "regular weight: the owner's font, not the bold span's");
}

#[test]
fn incremental_layout_equals_a_fresh_layout() {
    let big = sizes(28.0, 30.0);
    let red = StyleProps { mask: B_COLOR, color: 0xff0000ff, ..StyleProps::default() };
    let mut ui = ui_with(&[big, red]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    txt(&mut ui, p, "lead ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 2);
    let t = txt(&mut ui, s, "span");
    txt(&mut ui, p, " tail");
    ui.layout(root, 300.0, 300.0);
    // grow the span's font: the owner is re-measured (its preparation dropped)
    ui.set_style(s, 1);
    ui.set_text(t, units("a longer span text"));
    ui.layout(root, 300.0, 300.0);
    let inc = boxes(&ui, root);
    let pl_inc = ui.paras.get(&ui.index(p)).cloned().unwrap();
    ui.taffy.invalidate_all();
    ui.invalidate_layout();
    ui.layout(root, 300.0, 300.0);
    assert_eq!(boxes(&ui, root), inc);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(pl.lines, pl_inc.lines);
    assert_eq!(pl.pieces, pl_inc.pieces);
    // an inline component is one more item of the same paragraph; removing it gives the paragraph back as it was
    let v = el(&mut ui, 1, p, 0);
    ui.layout(root, 300.0, 300.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(pl.atoms.len(), 1);
    assert_eq!(ui.rich_owner(ui.index(t)), ui.index(p));
    ui.remove(v);
    ui.layout(root, 300.0, 300.0);
    assert_eq!(boxes(&ui, root), inc);
}

#[test]
fn block_properties_on_an_inline_span_warn_once() {
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 40.0, ..StyleProps::default() };
    let mut ui = ui_with(&[w]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    txt(&mut ui, s, "x");
    ui.layout(root, 300.0, 300.0);
    let w = ui.inline_warnings();
    assert_eq!(w.len(), 1);
    assert!(w[0].contains("width / height"), "{w:?}");
    // the width is ignored: the span is as wide as its text
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert!(pl.frags.iter().find(|f| f.bx == 1).unwrap().x1 < 40.0);
}

#[test]
fn a_hidden_span_keeps_the_text_around_it_in_one_paragraph() {
    let hidden = StyleProps { mask: B_DISPLAY, display: DISPLAY_NONE as u8, ..StyleProps::default() };
    let mut ui = ui_with(&[hidden]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    txt(&mut ui, p, "ab");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 1);
    txt(&mut ui, s, "gone");
    txt(&mut ui, p, "cd");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().expect("rich: an element child splits the text nodes");
    assert_eq!(String::from_utf16_lossy(&pl.units), "abcd");
    assert_eq!(pl.lines.len(), 1);
    assert_eq!(ui.node_box(s)[2..], [0.0, 0.0]);
}

// ───────── Inline components ─────────

fn fixed(w: f64, h: f64) -> StyleProps {
    StyleProps { mask: B_W | B_H, w_mode: SIZE_FIXED as u8, w, h_mode: SIZE_FIXED as u8, h, ..StyleProps::default() }
}

fn valign(v: u8, len: f32) -> StyleProps {
    StyleProps { mask4: T_VERTICALALIGN, vertical_align: v, vertical_align_len: len, ..StyleProps::default() }
}

fn merge(a: &StyleProps, b: &StyleProps) -> StyleProps {
    let mut p = a.clone();
    p.mask |= b.mask;
    p.mask2 |= b.mask2;
    p.mask3 |= b.mask3;
    p.mask4 |= b.mask4;
    if b.mask4 & T_VERTICALALIGN != 0 {
        p.vertical_align = b.vertical_align;
        p.vertical_align_len = b.vertical_align_len;
    }
    if b.mask & B_DISPLAY != 0 {
        p.display = b.display;
    }
    if b.mask & B_OVERFLOWY != 0 {
        p.overflow_y = b.overflow_y;
    }
    p
}

fn place(ui: &Ui, p: i64, c: i64) -> AtomPlace {
    let pl = ui.paras.get(&ui.index(p)).cloned().expect("a rich paragraph");
    *pl.atoms.iter().find(|a| a.node == ui.index(c)).expect("an inline component")
}

/// An inline component takes its margin box on the line, sits with its inline baseline on the line's baseline
/// (a box without a line box: the margin-box bottom), and its box is written at its place (content origin + line x).
#[test]
fn an_inline_component_sits_on_the_baseline_between_the_words() {
    let pad = StyleProps { mask: B_PADT | B_PADL, pad_t: 5.0, pad_l: 7.0, ..StyleProps::default() };
    let mut ui = ui_with(&[fixed(20.0, 10.0), pad]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 2);
    txt(&mut ui, p, "ab ");
    let v = el(&mut ui, 1, p, 1);
    let t = txt(&mut ui, p, " cd");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(String::from_utf16_lossy(&pl.units), "ab \u{fffc} cd");
    let l = pl.lines[0];
    assert_eq!(pl.lines.len(), 1);
    assert_eq!(l.height, 24.0, "a 10 px box below the ascent does not grow the line");
    let w_ab = ui.run_width(&units("ab "), 0, 3, 16.0, 400.0);
    let a = place(&ui, p, v);
    assert!((f64::from(a.x) - w_ab).abs() < 1e-9);
    assert!((a.y + 10.0 - (l.top + l.base)).abs() < 1e-9, "bottom on the baseline");
    let b = ui.node_box(v);
    assert_eq!(b[2..], [20.0, 10.0]);
    assert!((b[0] - crate::ui::taffy::q(7.0 + a.x) as f64).abs() < 1e-9 && (b[1] - crate::ui::taffy::q(5.0 + a.y) as f64).abs() < 1e-9);
    // the text after it starts after its width
    let cd = pl.pieces.iter().find(|q| q.node == ui.index(t)).unwrap();
    assert!((f64::from(cd.x) - (w_ab + 20.0)).abs() < 1e-9);
    // the paragraph's width: text + component
    assert!((f64::from(pl.lines[0].width) - (w_ab + 20.0 + ui.run_width(&units(" cd"), 0, 3, 16.0, 400.0))).abs() < 1e-9);
}

/// An auto-width component is shrink-to-fit — its max-content width when it fits, else its available width (never
/// below its min-content width); a percentage width resolves against the paragraph's content width.
#[test]
fn an_inline_component_shrinks_to_fit_and_resolves_percentages_against_the_paragraph() {
    let w = |v: f64| StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: v, ..StyleProps::default() };
    let pct = StyleProps { mask: B_W, w_mode: SIZE_PCT as u8, w: 0.5, ..StyleProps::default() };
    let mut ui = ui_with(&[w(300.0), w(60.0), pct]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "x ");
    let v = el(&mut ui, 1, p, 0);
    let inner = el(&mut ui, K_TEXT_EL as i32, v, 0);
    txt(&mut ui, inner, "hello world");
    let half = el(&mut ui, 1, p, 3);
    ui.layout(root, 400.0, 400.0);
    let hw = ui.run_width(&units("hello world"), 0, 11, 16.0, 400.0);
    assert!((ui.node_box(v)[2] - crate::ui::taffy::q(hw as f32) as f64).abs() < 1e-9, "max-content: {:?}", ui.node_box(v));
    assert_eq!(ui.node_box(v)[3], 24.0);
    assert_eq!(ui.node_box(half)[2], 150.0, "50% of the 300 px paragraph");
    // a narrow paragraph: the component wraps its text at the available width (min-content at least)
    ui.set_style(p, 2);
    ui.layout(root, 400.0, 400.0);
    let hello = ui.run_width(&units("hello"), 0, 5, 16.0, 400.0);
    let b = ui.node_box(v);
    assert!(b[2] >= hello - 1e-9 && b[2] <= 60.0 + 1e-9, "{b:?}");
    assert_eq!(b[3], 48.0, "two lines inside");
    assert_eq!(ui.node_box(half)[2], 30.0);
}

/// Baselines per display type — a flex box's first baseline, a block's last line box, the margin-box bottom of
/// an image, of a box clipping its overflow and of a box without a line.
#[test]
fn inline_component_baselines_follow_the_display_type() {
    let flex = StyleProps { mask: B_DISPLAY, display: DISPLAY_FLEX as u8, ..StyleProps::default() };
    let clip = StyleProps { mask: B_OVERFLOWY, overflow_y: 2, ..StyleProps::default() };
    let w40 = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 40.0, ..StyleProps::default() };
    let mut ui = ui_with(&[flex, clip, w40]);
    let mut base_of = |style: i32| -> (f64, f64) {
        let root = el(&mut ui, 1, 0, 0);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
        txt(&mut ui, p, "a ");
        let v = el(&mut ui, 1, p, style);
        // two lines inside the component (wraps at 40 px)
        let w = el(&mut ui, 1, v, 3);
        let inner = el(&mut ui, K_TEXT_EL as i32, w, 0);
        txt(&mut ui, inner, "one two");
        ui.layout(root, 400.0, 400.0);
        let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
        let l = pl.lines[0];
        let a = place(&ui, p, v);
        ((l.top + l.base - a.y).into(), a.h.into())
    };
    let first = super::super::text::baseline(16.0, 24.0);
    let (b, h) = base_of(0);
    assert_eq!(h, 48.0);
    assert!((b - (24.0 + first)).abs() < 1e-9, "block: the last line box ({b})");
    let (b, _) = base_of(1);
    assert!((b - first).abs() < 1e-9, "flex: the first baseline ({b})");
    let (b, h) = base_of(2);
    assert!((b - h).abs() < 1e-9, "overflow hidden: the bottom edge ({b})");
}

/// For components: every `vertical-align` value, the line grows to hold a tall component, top / bottom go to the
/// line's edges.
#[test]
fn vertical_align_places_inline_components() {
    let vals = [VA_BASELINE, VA_SUB, VA_SUPER, VA_LEN, VA_MIDDLE, VA_TEXT_TOP, VA_TEXT_BOTTOM, VA_TOP, VA_BOTTOM];
    let tall = fixed(10.0, 40.0);
    let styles: Vec<StyleProps> = vals.iter().map(|&v| merge(&tall, &valign(v, 6.0))).collect();
    let [a0, d0] = {
        let mut ui = ui_with(&[]);
        ui.font_metrics(16.0, 400.0)
    };
    let base0 = (24.0 - (a0 + d0)) / 2.0 + a0;
    for (k, &v) in vals.iter().enumerate() {
        let mut ui = ui_with(&styles);
        let root = el(&mut ui, 1, 0, 0);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
        txt(&mut ui, p, "x");
        let c = el(&mut ui, 1, p, k as i32 + 1);
        ui.layout(root, 400.0, 400.0);
        let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
        let l = pl.lines[0];
        let a = place(&ui, p, c);
        let base = l.top + l.base;
        // the component's bottom (its baseline: no line box inside) against the root baseline
        let want = match v {
            VA_BASELINE => Some(0.0),
            VA_SUB => Some(16.0 / 5.0 + 1.0),
            VA_SUPER => Some(-(16.0 / 3.0 + 1.0)),
            VA_LEN => Some(-6.0),
            VA_MIDDLE => Some(-4.0 + 20.0),
            VA_TEXT_TOP => Some(-a0 + 40.0),
            VA_TEXT_BOTTOM => Some(d0),
            _ => None,
        };
        if let Some(want) = want {
            let para = ui.flatten_para(ui.index(p), pl.boxes[0].fid, &|_, _| Edges::default());
            let atom = &para.atoms[0];
            let shift = para.shift_of(0, atom.valign, atom.valign_len, 40.0, 0.0, 0.0);
            assert_eq!(shift, want as f32, "alignment {v}");
            assert_eq!(a.y, (base + shift) - 40.0, "alignment {v}");
        } else if v == VA_TOP {
            assert!((a.y - l.top).abs() < 1e-9);
        } else {
            assert!((a.y + 40.0 - (l.top + l.height)).abs() < 1e-9);
        }
        // the line holds the component and the strut
        assert!(a.y >= l.top - 1e-9 && a.y + 40.0 <= l.top + l.height + 1e-9, "{v}: {a:?} in {l:?}");
        assert!(l.height >= 40.0 && f64::from(l.base) >= base0);
        assert_eq!(ui.node_box(p)[3], crate::ui::taffy::q(l.height) as f64);
    }
}

/// A component is one unbreakable unit with break opportunities on both sides (not before a no-start mark);
/// one wider than the line overflows on its own line.
#[test]
fn inline_components_break_like_one_unit() {
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 50.0, ..StyleProps::default() };
    let mut ui = ui_with(&[w, fixed(30.0, 10.0), fixed(80.0, 10.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "ab");
    let c1 = el(&mut ui, 1, p, 2);
    txt(&mut ui, p, "。");
    let c2 = el(&mut ui, 1, p, 3);
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    // "ab" + 30 px > 50: the component moves down and takes the full stop with it (no break before it); the 80 px one overflows alone
    let a1 = place(&ui, p, c1);
    let a2 = place(&ui, p, c2);
    assert_eq!((a1.line, a2.line), (1, 2), "{:?}", pl.lines);
    assert_eq!(a1.x, 0.0);
    assert_eq!(a2.x, 0.0);
    assert_eq!(ui.node_box(c2)[2], 80.0);
    assert!(ui.extent(p)[0] >= 80.0, "the overflowing component is in the paragraph's extent");
    // min-content: the widest unit
    let [mn, _] = {
        let para = ui.taffy.nodes[ui.index(p) as usize].para.clone().unwrap();
        let mn_az = AtomSizes::new(&para, para.atoms.iter().map(|a| AtomSize { w: if a.node == ui.index(c1) { 30.0 } else { 80.0 }, h: 10.0, ..Default::default() }).collect());
        para.intrinsic(&mut ui, &mn_az, &mn_az)
    };
    assert_eq!(mn, 80.0);
}

/// `line-clamp` cuts the components after its last line (zero box, not painted, not hit); the ellipsis cuts a
/// whole component, never half of one.
#[test]
fn line_clamp_and_the_ellipsis_cut_whole_components() {
    let clamp = StyleProps { mask4: T_LINECLAMP, line_clamp: 2, mask: B_W, w_mode: SIZE_FIXED as u8, w: 70.0, ..StyleProps::default() };
    let mut ui = ui_with(&[clamp, fixed(20.0, 10.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "aaa ");
    let c1 = el(&mut ui, 1, p, 2);
    txt(&mut ui, p, " bb");
    let c2 = el(&mut ui, 1, p, 2);
    txt(&mut ui, p, " cc dd ee ff");
    let c3 = el(&mut ui, 1, p, 2);
    let inner = el(&mut ui, 1, c3, 2);
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(pl.lines.len(), 2);
    assert!(!place(&ui, p, c1).clipped);
    assert!(place(&ui, p, c3).clipped, "after the last line");
    assert!(ui.inline_clipped(ui.index(c3)));
    assert_eq!(ui.node_box(c3)[2..], [0.0, 0.0]);
    let [ex, _] = pl.ellipsis.expect("an ellipsis");
    // whatever is kept on the second line ends before the ellipsis
    for a in pl.atoms.iter().filter(|a| !a.clipped && a.line == 1) {
        assert!(a.x + a.w <= ex + 1e-9);
    }
    // not hit, not painted (the producer sends it hidden)
    let b = ui.node_box(inner);
    assert_ne!(ui.hit_test(root, b[0] + 1.0, b[1] + 1.0), inner);
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let hidden = frame.commands.iter().any(|c| matches!(c, Command::Box(r) if r.id == crate::ui::scene::group_id(c3 as u32) && r.opacity == 0.0));
    assert!(hidden, "the cut component is sent with opacity 0");
    // a wider box: everything fits, nothing is cut any more
    ui.set_style(p, 0);
    ui.layout(root, 400.0, 400.0);
    assert!(!ui.inline_clipped(ui.index(c3)));
    let _ = c2;
}

/// `truncate` drops the component the ellipsis would cut in half.
#[test]
fn truncate_drops_a_component_cut_by_the_ellipsis() {
    // as in CSS, only a box that clips gets the ellipsis
    let open = StyleProps { mask2: C_WS | C_TEXTOVERFLOW, whitespace: 1, text_overflow: 1, mask: B_W, w_mode: SIZE_FIXED as u8, w: 40.0, ..StyleProps::default() };
    let mut ui = ui_with(&[open.clone(), fixed(30.0, 10.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "a");
    el(&mut ui, 1, p, 2);
    txt(&mut ui, p, "bcdef");
    ui.layout(root, 400.0, 400.0);
    assert!(ui.paras.get(&ui.index(p)).unwrap().ellipsis.is_none());
    let tr = StyleProps { mask2: open.mask2 | C_OVERFLOWX, overflow_x: 2, ..open };
    let mut ui = ui_with(&[tr, fixed(30.0, 10.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    txt(&mut ui, p, "a");
    let c = el(&mut ui, 1, p, 2);
    txt(&mut ui, p, "bcdef");
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert!(place(&ui, p, c).clipped);
    let [ex, _] = pl.ellipsis.unwrap();
    let wa = ui.run_width(&units("a"), 0, 1, 16.0, 400.0);
    assert!((f64::from(ex) - wa).abs() < 1e-9, "the ellipsis right after 'a': {ex}");
    // the component moves out and its paragraph goes: it is painted again
    ui.insert(root, c, 0);
    ui.remove(p);
    ui.layout(root, 400.0, 400.0);
    assert!(!ui.inline_clipped(ui.index(c)));
}

/// A point on a component hits into its subtree (events bubble button → span → owner); the text around it
/// still hits its text nodes; a component inside a span is positioned through the span's box.
#[test]
fn hit_testing_enters_inline_components() {
    let chip = StyleProps { mask: B_PADL, pad_l: 4.0, ..StyleProps::default() };
    let mut ui = ui_with(&[fixed(30.0, 20.0), chip]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    let a = txt(&mut ui, p, "go ");
    let s = el(&mut ui, K_TEXT_EL as i32, p, 2);
    let btn = el(&mut ui, 3, s, 1);
    let label = el(&mut ui, 1, btn, 0);
    let _ = label;
    txt(&mut ui, p, " now");
    ui.layout(root, 400.0, 400.0);
    let at = place(&ui, p, btn);
    let x = f64::from(at.x) + 5.0;
    let y = f64::from(at.y) + 5.0;
    assert_eq!(ui.hit_test(root, x, y), btn);
    let tree = crate::ui::hit_test::UiHitTree { ui: &ui, transport: None, root };
    assert_eq!(tree.pick(x, y), btn);
    // the button's absolute position on screen: its box plus the span's (the content box)
    let r = ui.node_box(btn);
    let sb = ui.node_box(s);
    assert!((sb[0] + r[0] - f64::from(at.x)).abs() <= 1.0 / 128.0 && (sb[1] + r[1] - f64::from(at.y)).abs() <= 1.0 / 128.0, "{sb:?} {r:?} {at:?}");
    let pa = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let q = pa.pieces.iter().find(|q| q.node == ui.index(a)).copied().unwrap();
    assert_eq!(ui.hit_test(root, f64::from(q.x) + 1.0, f64::from(q.y) - 1.0), a);
}

#[test]
fn translated_spans_move_their_text_and_inline_components_outside_the_paragraph() {
    use crate::transport::{Config, Transport};
    use crate::ui::hit_test::UiHitTree;
    let mut ui = ui_with(&[fixed(30.0, 20.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let span = i32::try_from(K_TEXT_EL).unwrap();
    let p = el(&mut ui, span, root, 0);
    let outer = el(&mut ui, span, p, 0);
    let inner = el(&mut ui, span, outer, 0);
    let text = txt(&mut ui, inner, "link");
    let button = el(&mut ui, 3, inner, 1);
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).unwrap();
    let q = pl.pieces.iter().find(|q| q.node == ui.index(text)).unwrap();
    let (x, y) = (f64::from(q.x) + 1.0, f64::from(q.y) - 1.0);
    let at = place(&ui, p, button);
    let t = Transport::new(Config::default()).unwrap();
    let side = t.side();
    side.begin_publish();
    side.publish_value_row(1, &crate::wire::ValuePresented { vid: 1, value: 100., ..Default::default() });
    side.end_publish(0);
    ui.bind_move(outer, 0, 1);
    ui.bind_move(inner, 1, 1);
    let tree = UiHitTree { ui: &ui, transport: Some(&t), root };
    assert_eq!(tree.pick(x, y), p);
    assert_eq!(tree.pick(x + 100., y + 100.), text);
    assert_eq!(tree.pick(f64::from(at.x) + 105., f64::from(at.y) + 105.), button);
}

#[test]
fn removing_inline_children_before_relayout_never_panics_or_hits_reused_slots() {
    use crate::ui::hit_test::UiHitTree;
    let mut ui = ui_with(&[fixed(30.0, 20.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let span = i32::try_from(K_TEXT_EL).unwrap();
    let p = el(&mut ui, span, root, 0);
    let link = el(&mut ui, span, p, 0);
    let text = txt(&mut ui, link, "click");
    let button = el(&mut ui, 3, p, 1);
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).unwrap().clone();
    let q = pl.pieces.iter().find(|q| q.node == ui.index(text)).unwrap();
    let (tx, ty) = (f64::from(q.x) + 1.0, f64::from(q.y) - 1.0);
    let at = place(&ui, p, button);
    let (bx, by) = (f64::from(at.x) + 2.0, f64::from(at.y) + 2.0);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(tx, ty), text);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(bx, by), button);

    // 1) Deleted and unallocated slots do not panic before the next layout.
    ui.remove(link);
    ui.remove(button);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(tx, ty), p);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(bx, by), p);

    // 2) Reusing the freed arena slots for unrelated elements elsewhere does not ABA-alias.
    let unrelated_a = el(&mut ui, 1, root, 0);
    let unrelated_b = el(&mut ui, 1, root, 0);
    assert_ne!(UiHitTree { ui: &ui, transport: None, root }.pick(tx, ty), unrelated_a);
    assert_ne!(UiHitTree { ui: &ui, transport: None, root }.pick(bx, by), unrelated_b);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(tx, ty), p);
}

/// A change inside a component re-measures it (the paragraph's preparation is kept) and incremental layout
/// equals a fresh one; the component's own change re-flattens.
#[test]
fn a_change_inside_a_component_keeps_the_paragraph_preparation() {
    let mut ui = ui_with(&[fixed(30.0, 20.0), fixed(90.0, 20.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    txt(&mut ui, p, "lead ");
    let v = el(&mut ui, 1, p, 0);
    let inner = el(&mut ui, 1, v, 1);
    txt(&mut ui, p, " tail text");
    ui.layout(root, 120.0, 400.0);
    let ip = ui.index(p) as usize;
    let before = ui.taffy.nodes[ip].para.clone().unwrap();
    ui.set_style(inner, 2);
    ui.layout(root, 120.0, 400.0);
    let after = ui.taffy.nodes[ip].para.clone().unwrap();
    assert!(Arc::ptr_eq(&before, &after), "the preparation survives a change inside a component");
    assert_eq!(ui.node_box(v)[2], 90.0);
    let inc = boxes(&ui, root);
    let pl_inc = ui.paras.get(&ui.index(p)).cloned().unwrap();
    ui.taffy.invalidate_all();
    ui.invalidate_layout();
    ui.layout(root, 120.0, 400.0);
    assert_eq!(boxes(&ui, root), inc);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    assert_eq!(pl.atoms, pl_inc.atoms);
    assert_eq!(pl.lines, pl_inc.lines);
}

/// An inline component is the containing block of the `absolute` boxes inside it.
#[test]
fn an_inline_component_contains_its_absolute_descendants() {
    let abs = StyleProps {
        mask: B_W | B_H,
        w_mode: SIZE_FIXED as u8,
        w: 4.0,
        h_mode: SIZE_FIXED as u8,
        h: 4.0,
        mask2: C_POSITION | C_INSETL | C_INSETT,
        position: POS_ABSOLUTE as u8,
        inset_l_mode: LEN_PX as u8,
        inset_l: 2.0,
        inset_t_mode: LEN_PX as u8,
        inset_t: 3.0,
        ..StyleProps::default()
    };
    let mut ui = ui_with(&[fixed(30.0, 20.0), abs]);
    let root = el(&mut ui, 1, 0, 0);
    let pad = el(&mut ui, 1, root, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, pad, 0);
    txt(&mut ui, p, "text ");
    let v = el(&mut ui, 1, p, 1);
    let dot = el(&mut ui, 1, v, 2);
    ui.layout(root, 400.0, 400.0);
    assert_eq!(ui.node_box(dot), [2.0, 3.0, 4.0, 4.0], "relative to the component, not the root");
    // relaid out after a change inside the component (layout-random): the component and the owner already have boxes,
    // and they are not static ancestors to subtract (the component is the containing block)
    assert!(ui.node_box(v)[0] > 0.0);
    txt(&mut ui, v, "x");
    ui.layout(root, 400.0, 400.0);
    assert_eq!(ui.node_box(dot), [2.0, 3.0, 4.0, 4.0], "an incremental layout places it as a fresh one");
}

/// An owner's font change reaches the inline components inside its spans (layout-random): the spans' fonts are set when
/// the paragraph is prepared, before the components are measured, not only at the final layout.
#[test]
fn an_inline_component_in_a_span_follows_the_owners_font() {
    let big = sizes(24.0, 32.0);
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 80.0, ..StyleProps::default() };
    let mut ui = ui_with(&[big, w]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 1);
    let s = el(&mut ui, K_TEXT_EL as i32, p, 0);
    let v = el(&mut ui, 1, s, 2);
    txt(&mut ui, v, "hello");
    txt(&mut ui, s, " world");
    ui.layout(root, 300.0, 300.0);
    assert_eq!(ui.node_box(v)[3], 32.0, "the owner's 24 / 32 font");
    ui.set_style(p, 0);
    ui.layout(root, 300.0, 300.0);
    let inc = boxes(&ui, root);
    assert_eq!(ui.node_box(v)[3], 24.0, "the default 16 / 24 font");
    ui.taffy.invalidate_all();
    ui.invalidate_layout();
    ui.layout(root, 300.0, 300.0);
    assert_eq!(boxes(&ui, root), inc);
}

/// A component inside a component: measuring the outer paragraph lays out the inner component at its min- and max-content
/// sizes (for its baseline); its final layout is still at its final size (the flex items fit in it), and a fresh layout
/// gives the same boxes. (The layout-random case that needed `TNode::relayout` is the `rich nested components` golden.)
#[test]
fn a_nested_inline_component_is_laid_out_at_its_final_size() {
    let wrap = StyleProps { mask: B_DISPLAY | B_H, display: DISPLAY_FLEX as u8, h_mode: SIZE_FIXED as u8, h: 96.0, mask2: C_WRAP, wrap: 1, ..StyleProps::default() };
    let flex = StyleProps { mask: B_DISPLAY, display: DISPLAY_FLEX as u8, ..StyleProps::default() };
    let fit = StyleProps { mask: B_W, w_mode: SIZE_FIT as u8, ..StyleProps::default() };
    let grow = StyleProps { mask: B_GROW, grow: 1.0, ..StyleProps::default() };
    let mut ui = ui_with(&[wrap, flex, fit, grow, sizes(24.0, 32.0)]);
    for width in [131.0, 400.0, 100.0] {
        let root = el(&mut ui, 1, 0, 2);
        let p = el(&mut ui, K_TEXT_EL as i32, root, 5);
        let outer = el(&mut ui, 3, p, 3);
        let q = el(&mut ui, K_TEXT_EL as i32, outer, 0);
        let inner = el(&mut ui, 1, q, 1);
        let a = txt(&mut ui, inner, "hello world foo bar");
        let b = el(&mut ui, 1, inner, 4);
        txt(&mut ui, b, "a b c d e f g3 wide text");
        let r = el(&mut ui, K_TEXT_EL as i32, outer, 0);
        txt(&mut ui, r, "hello world foo bar");
        ui.layout(root, width, 177.0);
        let w = ui.node_box(inner)[2];
        for c in [a, b] {
            let bx = ui.node_box(c);
            assert!(bx[0] + bx[2] <= w + 0.5, "{width}: a flex item of the {w} px wide component ends at {}", bx[0] + bx[2]);
        }
        let fresh = boxes(&ui, root);
        ui.taffy.invalidate_all();
        ui.invalidate_layout();
        ui.layout(root, width, 177.0);
        assert_eq!(boxes(&ui, root), fresh);
        ui.remove(root);
    }
}

/// A rich paragraph's owner becomes a span when its parent `Text` stops being `display: flex` (layout-random): Taffy no
/// longer visits it, so its own table must go when the new paragraph is prepared, or its fragment rects stay empty (it
/// still reads as an owner).
#[test]
fn an_owner_whose_parent_text_shows_becomes_a_span() {
    let red = StyleProps { mask: B_COLOR, color: 0xff0000ff, ..StyleProps::default() };
    let flex = StyleProps { mask: B_DISPLAY, display: DISPLAY_FLEX as u8, ..StyleProps::default() };
    let mut ui = ui_with(&[red, flex]);
    let root = el(&mut ui, 1, 0, 0);
    let a = el(&mut ui, K_TEXT_EL as i32, root, 2);
    let s = el(&mut ui, K_TEXT_EL as i32, a, 0);
    txt(&mut ui, s, "own ");
    let inner = el(&mut ui, K_TEXT_EL as i32, s, 1);
    txt(&mut ui, inner, "span");
    ui.layout(root, 300.0, 300.0);
    assert!(ui.paras.contains_key(&ui.index(s)), "a rich paragraph of its own in the flex Text");
    ui.set_style(a, 0);
    ui.layout(root, 300.0, 300.0);
    assert!(ui.paras.contains_key(&ui.index(a)));
    let rects = ui.inline_rects(ui.index(s));
    assert_eq!(rects.len(), 1, "one fragment on the line");
    ui.taffy.invalidate_all();
    ui.invalidate_layout();
    ui.layout(root, 300.0, 300.0);
    assert_eq!(ui.inline_rects(ui.index(s)), rects);
}

/// A component is one cluster of the selection model (U+FFFC) and an atomic run.
#[test]
fn an_inline_component_is_one_unit_of_the_text_geometry() {
    let mut ui = ui_with(&[fixed(30.0, 10.0)]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 0);
    let a = txt(&mut ui, p, "ab");
    let v = el(&mut ui, 1, p, 1);
    txt(&mut ui, p, "cd");
    ui.layout(root, 400.0, 400.0);
    let (g, units) = ui.text_geometry(a).unwrap();
    assert_eq!(String::from_utf16_lossy(&units), "ab\u{fffc}cd");
    assert!(g.runs.iter().any(|r| r.para_off == 2 && r.len == 1 && r.kind == lapis_edit::geometry::RunKind::Atomic { node: v }));
    let c = &g.paragraphs[0].lines[0].clusters;
    let obj = c.iter().find(|c| c.off == 2).expect("the component's cluster");
    assert_eq!((obj.len, obj.w), (1, 30.0));
    // a point on the component's right half selects after it, never inside it
    let (pos, _) = g.closest_position(obj.x + 25.0, 4.0);
    assert_eq!(pos, 3);
}

/// A `<Link>` (kind 2 with the link flag) has the pointer cursor unless it sets one; its focus ring is one
/// ring per line fragment (`SetInlinePaint` rings).
#[test]
fn a_link_has_the_pointer_cursor_and_a_ring_per_line() {
    let ring = StyleProps { mask2: C_OUTLINEW | C_OUTLINEOFFSET, outline_w: 2.0, outline_offset: 2.0, ..StyleProps::default() };
    let w = StyleProps { mask: B_W, w_mode: SIZE_FIXED as u8, w: 80.0, ..StyleProps::default() };
    let deflt = StyleProps { mask3: M_CURSOR, cursor: 1, ..StyleProps::default() };
    let mut ui = ui_with(&[ring, w, deflt]);
    let root = el(&mut ui, 1, 0, 0);
    let p = el(&mut ui, K_TEXT_EL as i32, root, 2);
    txt(&mut ui, p, "see ");
    let link = el(&mut ui, K_TEXT_EL as i32, p, 1);
    ui.set_link_flag(link, true);
    let t = txt(&mut ui, link, "the design doc");
    ui.layout(root, 400.0, 400.0);
    assert_eq!(ui.cursor(t), CURSOR_POINTER);
    assert_eq!(ui.cursor(p), 0);
    ui.set_style(link, 3);
    assert_eq!(ui.cursor(t), 1, "a cursor the link sets wins");
    ui.set_style(link, 1);
    ui.layout(root, 400.0, 400.0);
    let pl = ui.paras.get(&ui.index(p)).cloned().unwrap();
    let frags: Vec<&Frag> = pl.frags.iter().filter(|f| f.node == ui.index(link)).collect();
    assert!(frags.len() >= 2, "the link wraps");
    let mut producer = Producer::new(root);
    let frame = producer.generate(&mut ui);
    let rings: Vec<_> = frame
        .commands
        .iter()
        .filter_map(|c| match c {
            Command::InlinePaint(r, v) if r.id == crate::ui::scene::group_id(link as u32) => Some(v.clone()),
            _ => None,
        })
        .flatten()
        .filter(|s| s.kind == InlineShapeKind::Ring)
        .collect();
    assert_eq!(rings.len(), frags.len());
    for (r, f) in rings.iter().zip(&frags) {
        assert_eq!((r.x as f64, r.a, r.b), (f.x0 as f64, 2.0, 2.0));
    }
}

#[test]
fn line_prefixes_preserve_f32_widths_for_nonmonotonic_probes() {
    let mut ui = ui_with(&[]);
    let p = Para {
        owner: 1, units: "ab".repeat(256).encode_utf16().collect(),
        items: vec![], boxes: vec![], atoms: vec![], opens: vec![0.; 513], closes: vec![0.; 514],
        runs: (0..256).map(|i| Run { s: i * 2, e: i * 2 + 2, fs: 12.1 + (i % 7) as f64, fk: 0. }).collect(),
        fk: 0., rich: true,
    };
    let mut cached = LineWidths::new(p.runs.len());
    let mut scan = LineWidths::default();
    for a in [0, 17, 0] {
        for b in (a+1..=512).chain((a+1..=512).rev()) {
            let expected = p.glyphs_with(&mut ui, a, b, &mut scan);
            assert_eq!(p.glyphs_with(&mut ui, a, b, &mut cached).to_bits(), expected.to_bits());
        }
    }
    eprintln!("rich run visits {} -> {}", scan.visits, cached.visits);
    assert!(cached.visits * 100 < scan.visits);
}

#[test]
fn deeply_nested_text_elements_classify_paragraph_owners_and_spans_in_linear_time() {
    let flex = StyleProps { mask: B_DISPLAY, display: DISPLAY_FLEX as u8, ..StyleProps::default() };
    let mut ui = ui_with(&[flex]);
    let root = el(&mut ui, 1, 0, 0);
    // 64 nested flex Text elements followed by one block Text owner and 32 nested inline spans.
    let mut cur = root;
    let mut flex_texts = Vec::new();
    for _ in 0..64 {
        cur = el(&mut ui, K_TEXT_EL as i32, cur, 1);
        flex_texts.push(cur);
    }
    let owner = el(&mut ui, K_TEXT_EL as i32, cur, 0);
    let mut span = owner;
    for _ in 0..32 {
        span = el(&mut ui, K_TEXT_EL as i32, span, 0);
    }
    for &ft in &flex_texts {
        assert!(!ui.is_para_owner(ui.index(ft)));
        assert!(!ui.is_inline_span(ui.index(ft)));
    }
    assert!(ui.is_para_owner(ui.index(owner)));
    assert!(!ui.is_inline_span(ui.index(owner)));
    assert!(!ui.is_para_owner(ui.index(span)));
    assert!(ui.is_inline_span(ui.index(span)));
}
