//! Embedded-font measurement in UTF-16 code units, including lone surrogates.
//! The UI tree uses `advance` before layout; platform shaping remains a separate adapter.
use crate::text_resources as font;
use crate::wire::Glyph;
pub fn extra(size: f64, weight: f64) -> f64 {
    if weight >= 600.0 {
        font::bold_offset(size)
    } else {
        0.0
    }
}
/// Embedded face for a face key (tree::fk_face: weight | ITALIC_FACE | numeric features | family id): family 1 (mono) is lith-mono, others lith-sans
/// (app fonts do not enter the reference renderer)
pub fn face_of(weight: u32) -> u32 {
    if super::tree::face_family(weight) == super::tree::FAMILY_MONO {
        font::FACE_MONO
    } else {
        font::FACE_SANS
    }
}
/// weight is a face key: synthetic italic and numeric features of embedded fonts do not change advances; only weight and face matter (lith-mono glyphs share one advance)
pub fn advance(code: u32, size: f64, weight: u32) -> f64 {
    font::face_advance(face_of(weight), font::glyph_of(code), size) + extra(size, (weight & 4095) as f64)
}
pub fn baseline(size: f64, line_height: f64) -> f64 {
    baseline_face(font::FACE_SANS, size, line_height)
}
pub fn baseline_face(face: u32, size: f64, line_height: f64) -> f64 {
    let a = font::face_ascent(face, size);
    (line_height - (a + font::face_descent(face, size))) / 2.0 + a
}
pub fn width(units: &[u16], size: f64, weight: f64) -> f64 {
    width_face(font::FACE_SANS, units, size, weight)
}
pub fn width_face(face: u32, units: &[u16], size: f64, weight: f64) -> f64 {
    let e = extra(size, weight);
    let mut width = 0.0;
    for &unit in units {
        width += font::face_advance(face, font::glyph_of(unit as u32), size) + e;
    }
    width
}
/// Width plus letter-spacing after each code point (pen positions as run_spaced)
pub(crate) fn spaced_width(face: u32, units: &[u16], size: f64, weight: f64, ls: f64) -> f64 {
    width_face(face, units, size, weight) + ls * super::tree::code_points(units) as f64
}
pub fn run(units: &[u16], pen: f64, y: f32, size: f64, extra: f64) -> Vec<Glyph> {
    run_spaced(font::FACE_SANS, units, pen, y, size, extra, 0.0)
}
/// run with letter-spacing: ls is added after each code point (not after a low surrogate); face is the embedded face
pub fn run_spaced(face: u32, units: &[u16], mut pen: f64, y: f32, size: f64, extra: f64, ls: f64) -> Vec<Glyph> {
    let mut glyphs = Vec::with_capacity(units.len());
    for &unit in units {
        if ls != 0.0 && !(0xdc00..=0xdfff).contains(&unit) && !glyphs.is_empty() {
            pen += ls;
        }
        let glyph = font::glyph_of(unit as u32);
        glyphs.push(Glyph {
            glyph,
            x: pen as f32,
            y,
        });
        pen += font::face_advance(face, glyph, size) + extra;
    }
    glyphs
}

use super::{
    scene::{self, style_motion, Command, T_COLOR},
    style::{B_COLOR, M_DELAY},
    tree::{self, Ui},
};

pub(crate) struct PositionedLine {
    pub start: usize,
    pub end: usize,
    pub x: f64,
    pub y: f32,
    pub dots: Option<f64>,
    pub decoration_end: Option<f32>,
}

/// The color node `i` paints with (its own, else the nearest ancestor's; a text node starts at its parent) and, after the
/// first frame, the color transition of the nearest node with one up to where the color comes from. Text fragments,
/// rich-paragraph pieces and icons all inherit it this way.
pub(super) fn text_paint(ui: &Ui, i: u32, first: bool) -> (u32, Option<crate::wire::Motion>, f32) {
    let mut p = if ui.kind_of(i) == tree::K_TEXT { ui.link(0, i) } else { i };
    let mut color = 0xff;
    let mut motion = None;
    let mut delay = 0.0;
    while p != 0 {
        let s = ui.props_at(p);
        if !first && motion.is_none() && s.transition as u32 & T_COLOR != 0 {
            motion = style_motion(s);
            if motion.is_some() {
                delay = if s.mask3 & M_DELAY != 0 { s.delay } else { 0.0 };
            }
        }
        if s.mask & B_COLOR != 0 {
            color = s.color;
            break;
        }
        p = ui.link(0, p);
    }
    (color, motion, delay)
}

// Layout decides line breaks. Each font backend supplies advances and cluster boundaries.
// Only the fragment containing the cut paints the ellipsis.
pub(super) fn position_lines(
    ui: &mut Ui, i: u32, units: &[u16], fragment: std::ops::Range<usize>,
    [fs, lh, fk]: [f64; 3], base: f64, decorated: bool,
    width: impl Fn(usize, usize) -> f64, dots_width: impl Fn() -> f64,
    continuation: impl Fn(usize) -> bool, emit: impl FnMut(PositionedLine),
) {
    let w = ui.box_at(i, 2);
    let parent = ui.link(0, i);
    // as in CSS, `text-overflow` needs a box that clips
    let ellipsis = parent != 0 && ui.props_at(parent).text_overflow == 1 && super::hit_test::overflow(ui.props_at(parent)) != 0;
    position_fragment(ui, w, ellipsis, units, fragment, [fs, lh, fk], base, decorated, width, dots_width, continuation, emit)
}

pub(crate) fn position_fragment(
    ui: &mut Ui, w: f64, ellipsis: bool, units: &[u16], fragment: std::ops::Range<usize>,
    [fs, lh, fk]: [f64; 3], base: f64, decorated: bool,
    width: impl Fn(usize, usize) -> f64, dots_width: impl Fn() -> f64,
    continuation: impl Fn(usize) -> bool, mut emit: impl FnMut(PositionedLine),
) {
    let fit = w + tree::PAINT_WRAP_FIT;
    let nowrap = tree::fk_nowrap(fk);
    let truncate = nowrap && ellipsis && width(0, units.len()) > fit;
    let clamp = if nowrap { 0 } else { tree::fk_clamp(fk) };
    let mut start = 0;
    let mut line = 0;
    let run = ui.measure_run(units, fs, fk);
    let mut breaks = super::text_layout::LineCursor::default();
    loop {
        let laid = if truncate { super::text_layout::Line { end: units.len() as u32, width: 0.0, next: units.len() as u32 } } else { ui.next_line_by(units, &mut breaks, start, fit, fk, &mut |ui, a, b| run.width(ui, units, a, b, fs, fk)) };
        let next = laid.next;
        let (st, end) = (start as usize, laid.end as usize);
        let shortened = truncate || (clamp != 0 && line + 1 == clamp && (next as usize) < units.len());
        let mut cut = end;
        let mut line_width = laid.width;
        if shortened {
            let ell = dots_width();
            cut = st;
            let mut pen = 0.0;
            while cut < end {
                let advance = width(cut, cut + 1);
                if pen + advance + ell > fit { break; }
                pen += advance;
                cut += 1;
            }
            let whole = |k: usize| (lapis_edit::seg::align(units, k as u32, lapis_edit::seg::Bias::Backward) as usize).max(st);
            cut = whole(cut);
            while cut > st && cut < end && continuation(cut) { cut = whole(cut - 1); }
            if !truncate {
                while cut > st && units[cut - 1] == 32 { cut -= 1; }
            }
            line_width = width(st, cut) + ell;
        }
        let s = st.max(fragment.start);
        let e = cut.min(fragment.end);
        let dots = shortened && fragment.contains(&cut);
        if s < e || dots {
            let offset = if truncate { 0.0 } else { tree::align_offset(fk, w, line_width) };
            let at = |k| offset + width(st, k);
            emit(PositionedLine {
                start: s, end: e, x: at(s), y: (base + line as f64 * lh) as f32,
                dots: dots.then(|| at(cut)),
                decoration_end: decorated.then(|| {
                    if dots || (!shortened && e == end) { (offset + line_width) as f32 } else { at(e) as f32 }
                }),
            });
        }
        if shortened || next as usize >= units.len() { break; }
        start = next;
        line += 1;
    }
}

/// Emit embedded glyphs with the tree's exact line breaks and ellipsis rules. Platform
/// shaping is intentionally a separate path; this routine never decodes UTF-8.
pub fn emit(
    ui: &mut super::tree::Ui,
    handle: i64,
    first: bool,
) -> Vec<super::scene::Command> {
    use crate::wire::{GlyphsRec, GLYPH_ITALIC, GLYPH_LINE_END, GLYPH_UNDERLINE};
    let id = scene::group_id(handle as u32);
    let i = ui.need(handle);
    let [fs, lh, fk] = ui.font_key(handle);
    // An inline run: units is the display text of the whole run and this node draws only [a, b); alone, a = 0 and b = full length
    let (units, a, b) = ui.inline_slice(i, fk);
    let (a, b) = (a as usize, b as usize);
    let weight = super::tree::fk_weight(fk) as f64;
    let face = face_of(super::tree::fk_face(fk));
    let base = baseline_face(face, fs, lh);
    let ls = super::tree::fk_tracking(fk) * fs;
    // Decoration bits map directly to GLYPH_UNDERLINE | GLYPH_LINE_THROUGH | GLYPH_OVERLINE
    let decor = super::tree::fk_decor(fk) * GLYPH_UNDERLINE;
    let extra = extra(fs, weight);
    let (color, motion, delay) = text_paint(ui, i, first);
    let mut glyphs = vec![];
    position_lines(ui, i, &units, a..b, [fs, lh, fk], base, decor != 0,
        |s, e| spaced_width(face, &units[s..e], fs, weight, ls),
        || 3.0 * (font::face_advance(face, font::glyph_of(46), fs) + extra + ls),
        |k| (0xdc00..=0xdfff).contains(&units[k]),
        |line| {
            let y = line.y;
            if line.start < line.end {
                glyphs.extend(run_spaced(face, &units[line.start..line.end], line.x, y, fs, extra, ls));
            }
            if let Some(x) = line.dots {
                glyphs.extend(run_spaced(face, &[46, 46, 46], x, y, fs, extra, ls));
            }
            if let Some(x) = line.decoration_end { glyphs.push(Glyph { glyph: GLYPH_LINE_END, x, y }); }
        });
    let mut out = vec![];
    if delay > 0.0 {
        out.push(Command::Delay { id, ms: delay });
    }
    out.push(Command::Glyphs(
        GlyphsRec {
            id,
            color,
            size: fs as f32,
            // Low 8 bits: 0 / 1 lith-sans (1 synthetic bold), 3 / 4 lith-mono
            font: (u32::from(weight >= 600.0) + if face == font::FACE_MONO { 3 } else { 0 }) | if super::tree::fk_italic(fk) { GLYPH_ITALIC } else { 0 } | decor,
            count: glyphs.len() as u32,
            motion: motion.unwrap_or_default(),
        },
        glyphs,
    ));
    out
}
