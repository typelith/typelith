//! The font key: the inherited text properties of a node, packed into the integer that the tree keeps in an f64,
//! and what of them decides how a text is read and placed.
pub(crate) const NOWRAP_KEY: u32 = 4096;
/// The font key fk (an integer stored in an f64, encoding all inherited text properties): weight is bits 0–11, nowrap bit 12 (NOWRAP_KEY),
/// text-align bits 13–14 (0 left, 1 center, 2 right); white-space preserve mode bits 15–16 (PRE_*), overflow-wrap bits 17–18
/// (OW_*), word-break bits 19–20 (WB_*).
pub(crate) const ALIGN_SHIFT: u32 = 13;
pub(crate) const PRE_SHIFT: u32 = 15;
pub(crate) const OWRAP_SHIFT: u32 = 17;
pub(crate) const WBREAK_SHIFT: u32 = 19;
/// letter-spacing: 10-bit two's complement of thousandths of an em, bits 21–30 (±0.5em; all 0 is 0, so the default key is unchanged).
/// From here on fk may exceed 32 bits (the groups below), so it is always decoded via u64.
pub(crate) const TRACK_SHIFT: u32 = 21;
#[inline]
pub(crate) fn fk_weight(fk: f64) -> u32 {
    (fk as u64 & 4095) as u32
}
/// letter-spacing (em)
#[inline]
pub(crate) fn fk_tracking(fk: f64) -> f64 {
    let q = ((fk as u64 >> TRACK_SHIFT) & 1023) as i64;
    (if q >= 512 { q - 1024 } else { q }) as f64 / 1000.0
}
/// The fk bits of letter-spacing (em quantized to thousandths, clamped to [-0.512, 0.511] em)
#[inline]
pub(crate) fn tracking_key(em: f64) -> u64 {
    let q = (em * 1000.0).round().clamp(-512.0, 511.0) as i64;
    ((q & 1023) as u64) << TRACK_SHIFT
}
/// font-style: italic: bit 31 of the font key, inherited as in CSS
pub(crate) const ITALIC_SHIFT: u32 = 31;
/// Text decoration: bits 32–34 of the font key, DECOR_UNDERLINE | DECOR_LINE_THROUGH | DECOR_OVERLINE.
/// Propagates as CSS decorations: an ancestor's are OR'ed into descendants and `none` there cannot remove them; absolutely positioned nodes do not inherit.
pub(crate) const DECOR_SHIFT: u32 = 32;
#[allow(dead_code)] // The compositor draws by bits; this is for tests and documentation
pub(crate) const DECOR_UNDERLINE: u32 = 1;
#[allow(dead_code)] // The compositor draws by bits; this is for tests and documentation
pub(crate) const DECOR_LINE_THROUGH: u32 = 2;
#[allow(dead_code)]
pub(crate) const DECOR_OVERLINE: u32 = 4;
/// Italic bit in the face key: measurement and platform fonts distinguish faces by "weight | ITALIC_FACE" (weight is at most 1000 and never reaches bit 12)
pub(crate) const ITALIC_FACE: u32 = 1 << 12;
#[inline]
pub(crate) fn fk_italic(fk: f64) -> bool {
    (fk as u64 >> ITALIC_SHIFT) & 1 != 0
}
#[inline]
pub(crate) fn fk_decor(fk: f64) -> u32 {
    ((fk as u64 >> DECOR_SHIFT) & 7) as u32
}
/// font-variant-numeric: bits 35–37 of the font key, inherited as in CSS; values as the record field (0 normal, 1 tabular, 2 proportional,
/// 3 lining, 4 oldstyle, 5 slashed-zero)
pub(crate) const NUMERIC_SHIFT: u32 = 35;
/// The two values above those: `cells-1` and `cells-2` (ui/platform_text.rs `into_cells`): each character takes one cell or two of the grid that a
/// digit gives. They and the numeric variants exclude each other: in cells every digit is as wide as the next.
pub(crate) const NUMERIC_CELLS: u32 = 6;
/// How many cells a character takes, of a face key; 0 without a grid.
#[inline]
pub(crate) fn face_cells(face: u32) -> u32 {
    ((face >> NUMERIC_FACE_SHIFT) & 7).saturating_sub(NUMERIC_CELLS - 1)
}
/// Position of font-variant-numeric in the face key (bits 13–15): it changes the platform font's OpenType features and therefore advances
pub(crate) const NUMERIC_FACE_SHIFT: u32 = 13;
#[inline]
pub(crate) fn fk_numeric(fk: f64) -> u32 {
    ((fk as u64 >> NUMERIC_SHIFT) & 7) as u32
}
/// font-family: family id, inherited as in CSS; 0 = sans (lith-sans / system UI font), 1 = mono (lith-mono / system monospace),
/// 2..63 = families under other theme names. The low 2 bits are font key bits 38–39, the high 4 bits 48–51 (40–47 are line-clamp).
/// When the theme gives sans / mono / another name fonts, crate::font_assets maps the id to the app's fonts.
pub(crate) const FAMILY_SHIFT: u32 = 38;
pub(crate) const FAMILY_HI_SHIFT: u32 = 48;
pub(crate) const FAMILY_MONO: u32 = 1;
/// Upper bound of family ids (exclusive)
pub(crate) const FAMILIES: u32 = 64;
/// Family id in the face key (bits 16–21); family 1 (mono) is the monospace bit MONO_FACE
pub(crate) const FAMILY_FACE_SHIFT: u32 = 16;
#[cfg_attr(not(test), allow(dead_code))] // Product code tests the family id (face_family); tests use this to write face keys
pub(crate) const MONO_FACE: u32 = FAMILY_MONO << FAMILY_FACE_SHIFT;
#[inline]
pub(crate) fn fk_family(fk: f64) -> u32 {
    (((fk as u64 >> FAMILY_SHIFT) & 3) | ((fk as u64 >> FAMILY_HI_SHIFT) & 15) << 2) as u32
}
/// Bits of the family id in the font key
#[inline]
pub(crate) fn family_key(family: u32) -> u64 {
    let f = (family.min(FAMILIES - 1)) as u64;
    ((f & 3) << FAMILY_SHIFT) | ((f >> 2) << FAMILY_HI_SHIFT)
}
/// Family id in the face key
#[inline]
pub(crate) fn face_family(face: u32) -> u32 {
    (face >> FAMILY_FACE_SHIFT) & (FAMILIES - 1)
}
/// line-clamp: bits 40–47 of the font key, the maximum number of lines, 0 = none. Passed down with the font key (set on a container it applies to each paragraph inside);
/// a descendant removes it with line-clamp-none; no effect under nowrap (as in CSS: a single line that does not fit is truncate's job)
pub(crate) const CLAMP_SHIFT: u32 = 40;
#[inline]
pub(crate) fn fk_clamp(fk: f64) -> u32 {
    ((fk as u64 >> CLAMP_SHIFT) & 255) as u32
}
/// Face key for measurement and glyphs: weight | ITALIC_FACE (italic) | font-variant-numeric << NUMERIC_FACE_SHIFT | family id << FAMILY_FACE_SHIFT
/// (family 1 is MONO_FACE)
#[inline]
pub(crate) fn fk_face(fk: f64) -> u32 {
    fk_weight(fk) | if fk_italic(fk) { ITALIC_FACE } else { 0 } | fk_numeric(fk) << NUMERIC_FACE_SHIFT | fk_family(fk) << FAMILY_FACE_SHIFT
}
/// Number of code points in [a, b) (letter-spacing is added after each code point, as in CSS; the low surrogate does not count)
#[inline]
pub(crate) fn code_points(t: &[u16]) -> usize {
    t.iter().filter(|&&u| !(0xdc00..=0xdfff).contains(&u)).count()
}
/// white-space preserve mode (normal and nowrap are 0; nowrap also has the NOWRAP_KEY bit)
pub(crate) const PRE_PRE: u32 = 1;
#[allow(dead_code)] // pre-wrap breaks lines like normal; only tests use it by name
pub(crate) const PRE_WRAP: u32 = 2;
pub(crate) const PRE_LINE: u32 = 3;
#[allow(dead_code)] // break-word and anywhere differ only in min-content; line breaking tests "not 0"
pub(crate) const OW_BREAK_WORD: u32 = 1;
pub(crate) const OW_ANYWHERE: u32 = 2;
pub(crate) const WB_BREAK_ALL: u32 = 1;
pub(crate) const WB_KEEP_ALL: u32 = 2;
#[inline]
pub(crate) fn fk_pre(fk: f64) -> u32 {
    ((fk as u64 >> PRE_SHIFT) & 3) as u32
}
#[inline]
pub(crate) fn fk_owrap(fk: f64) -> u32 {
    ((fk as u64 >> OWRAP_SHIFT) & 3) as u32
}
#[inline]
pub(crate) fn fk_wbreak(fk: f64) -> u32 {
    ((fk as u64 >> WBREAK_SHIFT) & 3) as u32
}
/// Text for layout (white space processing steps 1 and 2 of CSS Text 3): normal / nowrap treat newlines (`\r\n`, `\r`, `\n`) and tabs as spaces and
/// collapse runs of spaces into one; pre-line collapses spaces (tabs included) and removes spaces around newlines; pre / pre-wrap keep the text.
pub(crate) fn display_text(t: &[u16], fk: f64) -> std::borrow::Cow<'_, [u16]> {
    display_text_marks(t, fk, &mut [])
}
/// Like display_text, also mapping marks (increasing indices into the source) to indices in the display text: when an inline run is made of several text nodes,
/// this finds each node's part after white space collapsing.
pub(crate) fn display_text_marks<'a>(t: &'a [u16], fk: f64, marks: &mut [u32]) -> std::borrow::Cow<'a, [u16]> {
    let pre = fk_pre(fk);
    if pre == PRE_PRE || pre == PRE_WRAP {
        return std::borrow::Cow::Borrowed(t);
    }
    let lines = pre == PRE_LINE;
    if !t.iter().enumerate().any(|(k, &c)| c == 9 || (!lines && (c == 10 || c == 13)) || (c == 32 && k > 0 && matches!(t[k - 1], 9 | 32))) && !lines {
        return std::borrow::Cow::Borrowed(t);
    }
    let mut out: Vec<u16> = Vec::with_capacity(t.len());
    let mut k = 0;
    let mut m = 0;
    while k < t.len() {
        while m < marks.len() && marks[m] as usize <= k {
            marks[m] = out.len() as u32;
            m += 1;
        }
        let mut c = t[k];
        k += 1;
        if !lines && (c == 10 || c == 13) {
            c = 32;
        }
        let c = if c == 9 { 32 } else { c };
        if c == 32 && (out.last() == Some(&32) || out.last().is_some_and(|&p| p == 10 || p == 13)) {
            continue;
        }
        if (c == 10 || c == 13) && out.last() == Some(&32) {
            out.pop();
            for x in &mut marks[..m] {
                *x = (*x).min(out.len() as u32);
            }
        }
        if !lines && c == 32 && out.last() == Some(&32) {
            continue;
        }
        out.push(c);
    }
    for x in &mut marks[m..] {
        *x = out.len() as u32;
    }
    std::borrow::Cow::Owned(out)
}
#[inline]
pub(crate) fn fk_nowrap(fk: f64) -> bool {
    fk as u64 & NOWRAP_KEY as u64 != 0
}
#[inline]
pub(crate) fn fk_align(fk: f64) -> u32 {
    ((fk as u64 >> ALIGN_SHIFT) & 3) as u32
}
/// x offset of a line in the line box (CSS Text 3: a line that does not fit aligns to the start edge).
#[inline]
pub(crate) fn align_offset(fk: f64, box_w: f64, line_w: f64) -> f64 {
    let free = box_w - line_w;
    if free <= 0.0 || free.is_nan() {
        return 0.0;
    }
    match fk_align(fk) {
        1 => free / 2.0,
        2 => free,
        _ => 0.0,
    }
}
