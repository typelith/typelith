//! Painting rich paragraphs: every text node draws its own pieces (`SetGlyphs` / `SetTextRun`, in
//! paragraph-local coordinates, without decoration bits), spans and decorated owners send `SetInlinePaint` (per-line
//! backgrounds with the corners on the first / last slice, the declaring element's decoration lines), and a truncated
//! paragraph's owner draws the ellipsis in its own font and color.
use super::super::platform_text::SharedText;
use super::super::scene::{group_id, Command};
use super::*;
use crate::text_resources as font;
use crate::wire::{GlyphsRec, InlineLineStyle, InlinePaintRec, InlineShape, InlineShapeKind, TextGlyph, TextRunRec, GLYPH_ITALIC};

/// `textUnderlineOffset` of `underline-offset-auto` (the field is a length otherwise).
pub(crate) const UNDERLINE_OFFSET_AUTO: f32 = -32768.0;

fn head(out: &mut Vec<Command>, id: u32, delay: f32) {
    if delay > 0.0 {
        out.push(Command::Delay { id, ms: delay });
    }
}

impl Ui {
    /// The per-line rects of a span or text node inside a rich paragraph, in its own box coordinates.
    pub fn inline_rects(&self, i: u32) -> Vec<[f64; 4]> {
        match self.para_layout_of(i) {
            Some(pl) if pl.owner != i => pl.rects_of(i).into_iter().map(|r| r.map(f64::from)).collect(),
            _ => vec![],
        }
    }
    /// The rich-paragraph table of node `i` (a text node, span or owner of a rich paragraph).
    pub(crate) fn para_layout_of(&self, i: u32) -> Option<Arc<ParaLayout>> {
        let owner = if self.paras.contains_key(&i) { i } else { self.rich_owner(i) };
        if owner == 0 {
            return None;
        }
        self.paras.get(&owner).cloned()
    }
}

/// A text node of a rich paragraph with the embedded fonts (`text::emit` otherwise): its pieces' glyphs.
pub(crate) fn emit_text(ui: &mut Ui, h: i64, first: bool) -> Option<Vec<Command>> {
    let i = ui.need(h);
    let pl = ui.para_layout_of(i).filter(|pl| pl.owner != i)?;
    let id = group_id(h as u32);
    let [fs, _, fk] = ui.font_key(h);
    let weight = fk_weight(fk) as f64;
    let face = super::super::text::face_of(fk_face(fk));
    let extra = super::super::text::extra(fs, weight);
    let ls = fk_tracking(fk) * fs;
    let mut glyphs = vec![];
    for p in pl.pieces.iter().filter(|p| p.node == i) {
        glyphs.extend(super::super::text::run_spaced(face, &pl.units[p.s as usize..p.e as usize], p.x.into(), p.y, fs, extra, ls));
    }
    let (color, motion, delay) = super::super::text::text_paint(ui, i, first);
    let mut out = vec![];
    head(&mut out, id, delay);
    out.push(Command::Glyphs(
        GlyphsRec {
            id,
            color,
            size: fs as f32,
            font: (u32::from(weight >= 600.0) + if face == font::FACE_MONO { 3 } else { 0 }) | if fk_italic(fk) { GLYPH_ITALIC } else { 0 },
            count: glyphs.len() as u32,
            motion: motion.unwrap_or_default(),
        },
        glyphs,
    ));
    Some(out)
}

/// A text node of a rich paragraph with platform fonts (`platform_text::emit` otherwise): each piece is a slice of its
/// shaping run's shaping, as the layout measured it.
pub(crate) fn emit_text_platform(text: &SharedText, ui: &mut Ui, h: i64, first: bool) -> Option<Vec<Command>> {
    let i = ui.need(h);
    let pl = ui.para_layout_of(i).filter(|pl| pl.owner != i)?;
    let id = group_id(h as u32);
    let [fs, _, fk] = ui.font_key(h);
    let ls = fk_tracking(fk) * fs;
    let mut glyphs: Vec<TextGlyph> = vec![];
    // A run has a piece on each of its lines, and to look its shape up is to read all of its text.
    let mut last = None;
    for p in pl.pieces.iter().filter(|p| p.node == i) {
        let r = pl.runs[p.run as usize];
        let shape = match last {
            Some((run, shape)) if run == p.run => shape,
            _ => text.shape(&pl.units[r.s as usize..r.e as usize], r.fs, fk_face(r.fk)),
        };
        super::super::platform_text::write(&mut glyphs, &shape, (p.s - r.s) as usize, (p.e - r.s) as usize, p.y, p.x.into(), ls);
        last = Some((p.run, shape));
    }
    let (color, motion, delay) = super::super::text::text_paint(ui, i, first);
    let mut out = vec![];
    head(&mut out, id, delay);
    out.push(Command::TextRun(
        TextRunRec { id, color, size: fs as f32, flags: 0, count: glyphs.len() as u32, motion: motion.unwrap_or_default() },
        glyphs,
    ));
    Some(out)
}

/// The ellipsis of a truncated rich paragraph, on its owner's group in the owner's font and color; an empty record
/// when the owner drew one before and no longer does.
pub(crate) fn emit_ellipsis(text: Option<&SharedText>, ui: &mut Ui, i: u32, first: bool) -> Option<Command> {
    let pl = ui.paras.get(&i).cloned();
    let at = pl.as_ref().and_then(|pl| pl.ellipsis.map(|e| (e, pl.origin)));
    let had = ui.para_ellipsis.contains(&i);
    if at.is_none() && !had {
        return None;
    }
    let h = ui.handle_of(i);
    let id = group_id(h as u32);
    let root = pl.as_ref().map(|pl| pl.boxes[0].font).unwrap_or([16.0, 24.0, 400.0]);
    let [fs, _, fk] = root;
    let ls = fk_tracking(fk) * fs;
    let (color, _, _) = super::super::text::text_paint(ui, i, first);
    if at.is_some() {
        ui.para_ellipsis.insert(i);
    } else {
        ui.para_ellipsis.remove(&i);
    }
    if let Some(text) = text {
        let mut glyphs = vec![];
        if let Some(([x, y], o)) = at {
            let dots = text.shape(&[46, 46, 46], fs, fk_face(fk));
            super::super::platform_text::write(&mut glyphs, &dots, 0, 3, o[1] + y, (o[0] + x).into(), ls);
        }
        return Some(Command::TextRun(TextRunRec { id, color, size: fs as f32, count: glyphs.len() as u32, ..Default::default() }, glyphs));
    }
    let weight = fk_weight(fk) as f64;
    let face = super::super::text::face_of(fk_face(fk));
    let mut glyphs = vec![];
    if let Some(([x, y], o)) = at {
        glyphs = super::super::text::run_spaced(face, &[46, 46, 46], (o[0] + x).into(), o[1] + y, fs, super::super::text::extra(fs, weight), ls);
    }
    Some(Command::Glyphs(
        GlyphsRec {
            id,
            color,
            size: fs as f32,
            font: (u32::from(weight >= 600.0) + if face == font::FACE_MONO { 3 } else { 0 }) | if fk_italic(fk) { GLYPH_ITALIC } else { 0 },
            count: glyphs.len() as u32,
            ..Default::default()
        },
        glyphs,
    ))
}

/// Decoration metrics of a box's font: (underline top, underline thickness, strike-through top, ascent), em-relative
/// tops from the baseline in px.
fn deco_metrics(fs: f64, fk: f64, asc: f32) -> (f32, f32, f32, f32) {
    let mono = fk_family(fk) == FAMILY_MONO;
    let (ut, th) = if mono { (font::MONO_UNDERLINE_TOP, font::MONO_UNDERLINE_THICKNESS) } else { (font::UNDERLINE_TOP, font::UNDERLINE_THICKNESS) };
    ((ut * fs) as f32, (th * fs) as f32, (font::STRIKEOUT_TOP * fs) as f32, asc)
}

/// The `SetInlinePaint` of element `i` in a rich paragraph (a span, or the owner when a decoration reaches it), None when it
/// has nothing to send and sent nothing before.
pub(crate) fn emit_inline_paint(ui: &mut Ui, i: u32, first: bool) -> Option<Command> {
    let pl = ui.para_layout_of(i);
    let had = ui.para_painted.contains(&i);
    let Some(pl) = pl else {
        if had {
            ui.para_painted.remove(&i);
            let id = group_id(ui.handle_of(i) as u32);
            return Some(Command::InlinePaint(InlinePaintRec { id, ..Default::default() }, vec![]));
        }
        return None;
    };
    let is_owner = pl.owner == i;
    let b = pl.boxes.iter().position(|b| b.node == i)?;
    let bx = pl.boxes[b].clone();
    let s = ui.props_at(i);
    let origin = if is_owner { pl.origin } else { [0.0; 2] };
    let mut shapes: Vec<InlineShape> = vec![];
    // backgrounds (spans only: the owner's is its SetPaint), slice ends get the corners and the horizontal padding
    if !is_owner && s.mask & B_BG != 0 && s.bg & 255 != 0 {
        let radii = corner_radii(s);
        // Text in cells stands on whole ones, as high as the line: its ground joins that of the lines around it.
        let cells = face_cells(fk_face(bx.font[2])) > 0;
        let more = if cells { bx.half_leading() } else { 0.0 };
        for f in pl.frags.iter().filter(|f| f.bx as usize == b) {
            let (x0, x1) = (f.x0, f.x1);
            let (y0, y1) = (f.top - bx.pad_t - more, f.bottom + bx.pad_b + more);
            let l = |r: f32, on: bool| if on { r } else { 0.0 };
            shapes.push(InlineShape {
                kind: if cells { InlineShapeKind::Cells } else { InlineShapeKind::Rect },
                color: s.bg,
                x: x0,
                y: y0,
                w: (x1 - x0).max(0.0),
                h: (y1 - y0),
                a: l(radii[0], f.first),
                b: l(radii[1], f.last),
                c: l(radii[2], f.last),
                d: l(radii[3], f.first),
            });
        }
    }
    // decorations, drawn by the declaring element (CSS Text Decoration 3 §2): a span's own; the owner's own and the ones it
    // inherits from its block ancestors (they decorate the paragraph's line boxes)
    let (bits, decl) = if is_owner {
        let mut d = 0;
        let mut p = i;
        while p != 0 {
            let ps = ui.props_at(p);
            if ps.mask4 & T_TEXTDECORATION != 0 && ps.text_decoration != 0 {
                d = p;
                break;
            }
            p = ui.link(0, p);
        }
        (fk_decor(bx.font[2]), d)
    } else if s.mask4 & T_TEXTDECORATION != 0 && s.text_decoration != 0 {
        (1u32 << (s.text_decoration.min(3) - 1), i)
    } else {
        (0, 0)
    };
    let mut wavy = false;
    if bits != 0 && decl != 0 {
        let ds = ui.props_at(decl);
        let color = if ds.mask4 & T_TEXTDECORATIONCOLOR != 0 { ds.text_decoration_color } else { super::super::text::text_paint(ui, decl, true).0 };
        let mut style = if ds.mask4 & T_TEXTDECORATIONSTYLE != 0 { ds.text_decoration_style as u32 } else { InlineLineStyle::Solid };
        if style == InlineLineStyle::Wavy {
            wavy = true;
            style = InlineLineStyle::Solid;
        }
        let [fs, _, fk] = bx.font;
        let (ut, th, st, asc) = deco_metrics(fs, fk, bx.asc);
        let thick = if ds.mask4 & T_TEXTDECORATIONTHICKNESS != 0 && ds.text_decoration_thickness >= 0.0 { ds.text_decoration_thickness } else { th };
        let offset = if ds.mask4 & T_TEXTUNDERLINEOFFSET != 0 && ds.text_underline_offset != UNDERLINE_OFFSET_AUTO { Some(ds.text_underline_offset) } else { None };
        for f in pl.frags.iter().filter(|f| f.bx as usize == b && !f.tx0.is_nan()) {
            for (bit, y) in [(1u32, offset.unwrap_or(ut)), (2, st), (4, -asc)] {
                if bits & bit != 0 {
                    shapes.push(InlineShape {
                        kind: InlineShapeKind::Line,
                        color,
                        x: (origin[0] + f.tx0),
                        y: (origin[1] + f.base + y),
                        w: (f.tx1 - f.tx0),
                        h: thick,
                        a: style as f32,
                        ..Default::default()
                    });
                }
            }
        }
    }
    // the focus ring of a span (a `Link`): one ring per line slice, around its fragment rect (as Chrome's inline
    // outline); `ring-*` wins over `outline-*` as for boxes (`scene::emit_paint`)
    if !is_owner {
        let (rw, color, offset) = if s.ring_w > 0.0 {
            (s.ring_w, s.ring_color, s.ring_offset_w)
        } else if s.outline_w > 0.0 {
            (s.outline_w, if s.mask & B_OUTLINECOLOR != 0 { s.outline_color } else { super::super::text::text_paint(ui, i, true).0 }, s.outline_offset)
        } else {
            (0.0, 0, 0.0)
        };
        if rw > 0.0 {
            for f in pl.frags.iter().filter(|f| f.bx as usize == b) {
                let (y0, y1) = (f.top - bx.pad_t, f.bottom + bx.pad_b);
                shapes.push(InlineShape {
                    kind: InlineShapeKind::Ring,
                    color,
                    x: f.x0,
                    y: y0,
                    w: (f.x1 - f.x0).max(0.0),
                    h: (y1 - y0),
                    a: rw as f32,
                    b: offset as f32,
                    ..Default::default()
                });
            }
        }
    }
    if wavy {
        ui.inline_warn("decoration-wavy is drawn solid on native until vector paths".into());
    }
    if shapes.is_empty() && !had {
        return None;
    }
    if shapes.is_empty() {
        ui.para_painted.remove(&i);
    } else {
        ui.para_painted.insert(i);
    }
    let _ = first;
    let id = group_id(ui.handle_of(i) as u32);
    Some(Command::InlinePaint(InlinePaintRec { id, count: shapes.len() as u32, ..Default::default() }, shapes))
}
