//! UI style algorithm over the compiler's FIELDS table; masks and operation order matter.
#![forbid(unsafe_code)]

mod tokens;
use tokens::*;
pub(crate) use tokens::{Palette, PaletteTable};

include!(concat!(env!("OUT_DIR"), "/style_fields.rs"));

/// The four single-corner bits of mask4, in corner order top-left, top-right, bottom-right, bottom-left.
pub const T_RADII: u32 = T_RADIUSTL | T_RADIUSTR | T_RADIUSBR | T_RADIUSBL;

/// Single corner k (0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left) of a record (px; meaningful when its T_RADIUS* bit is set).
pub fn corner(d: &StyleProps, k: u32) -> f32 {
    match k {
        0 => d.radius_tl,
        1 => d.radius_tr,
        2 => d.radius_br,
        _ => d.radius_bl,
    }
}
fn corner_mut(d: &mut StyleProps, k: u32) -> &mut f32 {
    match k {
        0 => &mut d.radius_tl,
        1 => &mut d.radius_tr,
        2 => &mut d.radius_br,
        _ => &mut d.radius_bl,
    }
}
/// Forget the single corners (a later border-radius shorthand replaces them).
fn clear_corners(d: &mut StyleProps) {
    d.mask4 &= !T_RADII;
    d.radius_tl = 0.0;
    d.radius_tr = 0.0;
    d.radius_br = 0.0;
    d.radius_bl = 0.0;
    d.corner_scale = 0;
}
/// The effective corner radii [top-left, top-right, bottom-right, bottom-left] (px): a written corner wins over `radius`.
pub fn corner_radii(d: &StyleProps) -> [f32; 4] {
    let mut out = [d.radius as f32; 4];
    for (k, v) in out.iter_mut().enumerate() {
        if d.mask4 & (T_RADIUSTL << k) != 0 {
            *v = corner(d, k as u32);
        }
    }
    out
}

impl UiStyle {
    pub fn finish(&self, d: &mut StyleProps) {
        let ox: u32 = (d.overflow_x) as u32;
        let oy: u32 = (d.overflow_y) as u32;
        if (ox == 2u32) && (oy == 2u32) {
            d.overflow_x = (0u32) as u8;
        } else {
            if (ox != 0u32) || (oy != 0u32) {
                d.overflow_y = (1u32) as u8;
                d.overflow_x = ((if ox == 2u32 { 1u32 } else { 0u32 })
                    | (if oy == 2u32 { 2u32 } else { 0u32 })) as u8;
            }
        }
        if (d.mask & B_TRANSITION) == 0u32 {
            return;
        }
        if (d.mask & B_DURATION) == 0u32 {
            d.duration = if d.ease == 6 && d.ey1 > 0. { d.ey1.round() as u32 } else { 150 };
            d.mask |= B_DURATION;
            d.mask3 |= M_DUR_DEFAULT;
        }
        if (d.mask & B_EASE) == 0u32 {
            d.ease = (3u32) as u8;
            d.mask |= B_EASE;
            d.mask3 |= M_EASE_DEFAULT;
        }
    }
    pub fn units(&mut self, d: &mut StyleProps) {
        let r: u32 = d.rem_m;
        let r2: u32 = d.rem_m2;
        let fs: f64 = self.font_scale();
        if ((r | r2) != 0u32) && (fs != (1u32) as f64) {
            self.scale(d, r, r2, fs);
        }
        let x: u32 = d.dpx_m;
        let x2: u32 = d.dpx_m2;
        let ss: f64 = self.screen_scale();
        if ((x | x2) != 0u32) && (ss != (1u32) as f64) {
            self.scale(d, x, x2, (1u32) as f64 / ss);
        }
        d.rem_m = 0u32;
        d.rem_m2 = 0u32;
        d.dpx_m = 0u32;
        d.dpx_m2 = 0u32;
        // single corners: cornerScale holds their rem bits (0–3) and dpx bits (4–7), corner order TL TR BR BL
        let cs = d.corner_scale as u32;
        if cs != 0 {
            for k in 0..4u32 {
                let f = if cs & (1 << k) != 0 {
                    fs
                } else if cs & (16 << k) != 0 {
                    1.0 / ss
                } else {
                    1.0
                };
                if f != 1.0 {
                    let v = corner_mut(d, k);
                    *v = (*v as f64 * f) as f32;
                }
            }
            d.corner_scale = 0;
        }
        let mut rel: u32 = 0u32;
        if ((((d.pad_t_mode) as u32 | (d.pad_r_mode) as u32) | (d.pad_b_mode) as u32)
            | (d.pad_l_mode) as u32)
            != 0u32
        {
            rel |= REL_PAD;
        }
        if ((((d.mar_t_mode) as u32 | (d.mar_r_mode) as u32) | (d.mar_b_mode) as u32)
            | (d.mar_l_mode) as u32)
            != 0u32
        {
            rel |= REL_LEN;
        }
        if ((d.gap_x_mode) as u32 | (d.gap_y_mode) as u32) != 0u32 {
            rel |= REL_GAP;
        }
        if self.modes_above(d, U_FIT) {
            rel |= self.rel_of_modes(d);
        }
        d.rel = (rel) as u8;
        if (rel & REL_VP) != 0u32 {
            self.vp_used = 1u32;
        }
    }
    pub fn modes_above(&self, d: &mut StyleProps, u: u32) -> bool {
        (((((((((((((((((((((d.w_mode) as u32 > u)
            || ((d.h_mode) as u32 > u))
            || ((d.min_w_mode) as u32 > u))
            || ((d.max_w_mode) as u32 > u))
            || ((d.min_h_mode) as u32 > u))
            || ((d.max_h_mode) as u32 > u))
            || ((d.basis_mode) as u32 > u))
            || ((d.inset_t_mode) as u32 > u))
            || ((d.inset_r_mode) as u32 > u))
            || ((d.inset_b_mode) as u32 > u))
            || ((d.inset_l_mode) as u32 > u))
            || ((d.pad_t_mode) as u32 > u))
            || ((d.pad_r_mode) as u32 > u))
            || ((d.pad_b_mode) as u32 > u))
            || ((d.pad_l_mode) as u32 > u))
            || ((d.mar_t_mode) as u32 > u))
            || ((d.mar_r_mode) as u32 > u))
            || ((d.mar_b_mode) as u32 > u))
            || ((d.mar_l_mode) as u32 > u))
            || ((d.gap_x_mode) as u32 > u))
            || ((d.gap_y_mode) as u32 > u)
    }
    pub fn rel_of_modes(&self, d: &mut StyleProps) -> u32 {
        d.lengths().iter().fold(0, |rel, &(m, v)| rel | self.rel_of(m as u32, v))
    }
    pub fn rel_of(&self, mode: u32, v: f64) -> u32 {
        if (mode == U_VW) || (mode == U_VH) {
            return REL_VP;
        }
        if mode != U_CALC {
            return 0u32;
        }
        let k: u32 = (v) as u32;
        if (self.calc_term(k, 2u32) != (0u32) as f64)
            || (self.calc_term(k, 3u32) != (0u32) as f64)
        {
            REL_VP | REL_CALC
        } else {
            REL_CALC
        }
    }
    pub fn font_scale(&self) -> f64 {
        if self.font_scale_v == (0u32) as f64 {
            (1u32) as f64
        } else {
            self.font_scale_v
        }
    }
    pub fn screen_scale(&self) -> f64 {
        if self.screen_scale_v == (0u32) as f64 {
            (1u32) as f64
        } else {
            self.screen_scale_v
        }
    }
    pub fn set_font_scale(&mut self, n: f64) -> bool {
        let mut v = if n.is_nan() { 1.0 } else { n };
        let mx = 3.0;
        if v > mx {
            v = mx;
        }
        if v < FONT_SCALE_MIN {
            v = FONT_SCALE_MIN;
        }
        if v == self.font_scale() {
            return false;
        }
        self.font_scale_v = v;
        true
    }
    pub fn set_screen_scale(&mut self, n: f64) -> bool {
        let v: f64 = if n > 0.0 { n } else { 1.0 };
        if v == self.screen_scale() {
            return false;
        }
        self.screen_scale_v = v;
        true
    }
    pub(crate) fn token_color(&self, slot: u8, dark: bool) -> u32 {
        self.colors.get(usize::from(slot)).map_or(0, |c| c[usize::from(dark)])
    }
    pub fn vp_used(&self) -> bool {
        self.vp_used != 0u32
    }
    pub fn abs_px(&self, mode: u32, v: f64) -> f64 {
        if mode == SV_REM {
            return (v * (16u32) as f64) * self.font_scale();
        }
        if mode == SV_DPX {
            return v / self.screen_scale();
        }
        v
    }
    pub fn len_mode(&self, mode: u32) -> u32 {
        if mode == SV_PCT {
            return U_PCT;
        }
        if mode == SV_VW {
            return U_VW;
        }
        if mode == SV_VH {
            return U_VH;
        }
        if mode == SV_CALC {
            return U_CALC;
        }
        if mode == SV_AUTO {
            return U_AUTO;
        }
        if mode == SV_FIT {
            return U_FIT;
        }
        if mode == SV_MIN {
            return U_MIN;
        }
        if mode == SV_MAX {
            return U_MAX;
        }
        U_PX
    }
    pub fn len_val(&self, mode: u32, v: f64) -> f64 {
        if ((mode == SV_PCT) || (mode == SV_VW)) || (mode == SV_VH) {
            return v / (100u32) as f64;
        }
        if mode == SV_CALC {
            return v;
        }
        if mode >= SV_AUTO {
            return (0u32) as f64;
        }
        self.abs_px(mode, v)
    }
    pub fn box_mode(&self, mode: u32) -> u32 {
        let m: u32 = self.len_mode(mode);
        if (((m == U_PCT) || (m == U_VW)) || (m == U_VH)) || (m == U_CALC) {
            m
        } else {
            0u32
        }
    }
    fn box_value(&self, mode: u32, v: f64) -> (u8, f64) {
        match mode {
            super::environment::SV_SAFE => (super::environment::SAFE, v),
            super::environment::SV_KEYBOARD => (super::environment::KEYBOARD, v),
            _ => (self.box_mode(mode) as u8, self.len_val(mode, v)),
        }
    }

    fn custom_shadow(d: &mut StyleProps) {
        if d.shadow as u32 != SHADOW_CUSTOM {
            d.shadow = SHADOW_CUSTOM as u8;
            d.shadow_color = SHADOW_COLOR;
            d.shadow_x = 0.0;
            d.shadow_y = 0.0;
            d.shadow_blur = 0.0;
            d.shadow_spread = 0.0;
        }
    }

    pub fn env(&self) -> u32 {
        self.env
    }
    pub fn set_env(&mut self, mask: u32, bits: u32) -> bool {
        let e: u32 = (self.env & !mask) | (bits & mask);
        if e == self.env {
            return false;
        }
        self.env = e;
        true
    }
    pub fn env2(&self) -> u32 {
        self.env2
    }
    pub fn set_env2(&mut self, mask: u32, bits: u32) -> bool {
        let e: u32 = (self.env2 & !mask) | (bits & mask);
        if e == self.env2 {
            return false;
        }
        self.env2 = e;
        true
    }
    pub fn hi_used(&self) -> u32 {
        self.hi_used
    }
    pub fn merge(&self, d: &mut StyleProps, s: &StyleProps) {
        d.merge_fields(s);
        // single corners: the value and its rem / dpx bits come with the corner
        let corners = s.mask4 & T_RADII;
        if corners != 0 {
            let mut keep = 0xffu32;
            for k in 0..4u32 {
                if corners & (T_RADIUSTL << k) != 0 {
                    *corner_mut(d, k) = corner(s, k);
                    keep &= !(0x11 << k);
                }
            }
            d.corner_scale = ((d.corner_scale as u32 & keep) | (s.corner_scale as u32 & !keep)) as u8;
        }
    }

}

#[derive(Clone, Debug, PartialEq)]
pub struct StyleCond {
    pub phase: u8,
    pub req_container: u32,
    pub forbid_container: u32,
    pub req: u32,
    pub forbid: u32,
    pub rank: f64,
    pub req2: u32,
    pub forbid2: u32,
    /// `data-[state=X]` (plan S6.2 (b)): 0 = no condition, else the 1-based id of X in the program's data-state values; the
    /// node matches when its `data-state` value id is equal. data-state values take no state-word bit.
    pub state_eq: u16,
}
#[derive(Clone, Debug)]
pub struct StyleRecord {
    tokens: TokenRange,
    pub cond: StyleCond,
    pub props: StyleProps,
}

/// State is not shared across sessions. Callers pass borrowed number slices after the safe array API;
/// Class caches belong to the TS session.
#[derive(Default)]
pub struct UiStyle {
    pub(crate) environment: super::environment::Insets,
    styles: Vec<Vec<StyleRecord>>,
    tokens: Vec<TokenRef>,
    colors: Colors,
    breakpoints: Option<[f64; 5]>,
    containers: Vec<f64>,
    calcs: Vec<[f64; 5]>,
    keyframes: Vec<f64>,
    keyframe_starts: Vec<usize>,
    /// group-* / peer-* predicates: [kind, name marks, own state bit, own second-state bit, data-state value id (0 = none)].
    groups: Vec<[u32; 5]>,
    env: u32,
    env2: u32,
    hi_used: u32,
    vp_used: u32,
    font_scale_v: f64,
    screen_scale_v: f64,
    starting_used: bool,
    starting_mode: bool,
    pub(super) ending_mode: bool,
    /// The theme's `focusRing` color [light, dark] (0xRRGGBBAA); None = FOCUS_RING_DEFAULT.
    focus_ring: Option<[u32; 2]>,
}

/// Default `focusRing` token [light, dark]: blue-500 / blue-400, at least 3:1 against the
/// default light and dark backgrounds (WCAG 1.4.11).
pub const FOCUS_RING_DEFAULT: [u32; 2] = [0x3b82_f6ff, 0x60a5_faff];
/// Width and offset of the default focus ring (px).
pub const FOCUS_RING_WIDTH: f64 = 2.0;
pub const FOCUS_RING_OFFSET: f64 = 2.0;

fn word(v: f64) -> u32 {
    v as i64 as u32
}

const STYLE_CAPACITY: usize = u16::MAX as usize;

fn table_count(v: f64) -> Result<usize, &'static str> {
    if v.fract() != 0.0 || v < 0.0 || v > u32::MAX as f64 {
        return Err("invalid style table count");
    }
    Ok(v as usize)
}

impl UiStyle {
    /// Input is the compiler's FIELDS table; a bad table is rejected without partially replacing the old one.
    pub fn register(&mut self, data: &[f64]) -> Result<(), &'static str> {
        // Append envelope precedes the ordinary table. Each base is an optimistic
        // check against the live session, including inline calc allocations.
        let append = data.first() == Some(&-3.0);
        let (data, attrs, groups) = if append {
            let header = data.get(..6).ok_or("short style append header")?;
            if header[1] != self.styles.len() as f64 || header[2] != self.calcs.len() as f64
                || header[3] != self.keyframe_starts.len() as f64 {
                return Err("lapis: stale style dependency indices");
            }
            let attrs = table_count(header[4])?;
            let groups = table_count(header[5])?;
            if attrs > (32 - ATTR_BIT0) as usize || groups > (32 - GROUP_BIT0) as usize || groups < self.groups.len() {
                return Err("invalid style predicate count");
            }
            (&data[6..], attrs, groups)
        } else {
            (data, 0, 0)
        };
        if data.len() < TABLE_HEADER as usize {
            return Err("short style header");
        }
        // -8: records carry a ninth condition, the data-state value id (plan S6.2 (b)); emitted only when a record uses one.
        let stated = data[0] == -8.0;
        let phased = stated || data[0] == -6.0;
        let themed = phased || data[0] == -4.0;
        let extended = themed || data[0] == -2.0;
        let (n, start, screens, containers) = if extended {
            let count = *data.get(7).ok_or("short container header")?;
            if !count.is_finite() || count < 0.0 || count > 31.0 || count.fract() != 0.0 {
                return Err("invalid container count");
            }
            let end = 8 + count as usize;
            let sizes = data.get(8..end).ok_or("short container sizes")?;
            if sizes.iter().any(|v| !v.is_finite() || *v < 0.0) {
                return Err("invalid container size");
            }
            (table_count(data[1])?, end, &data[2..7], sizes.to_vec())
        } else {
            (table_count(data[0])?, 6, &data[1..6], Vec::new())
        };
        let mut start = start;
        let mut tokens = Vec::new();
        let colors = if themed { Some(colors(data, &mut start)?) } else { None };
        let token_base = if append { self.tokens.len() } else { 0 };
        let base = if append { self.styles.len() } else { 0 };
        if n > STYLE_CAPACITY - base {
            return Err("lapis: 65535 style capacity exhausted, restart the session");
        }
        if append && (data.iter().any(|v| !v.is_finite()) || !extended
            || (base > 0 && (self.breakpoints.as_ref().map(|b| b.as_slice()) != Some(screens)
                || self.containers != containers))) {
            return Err("invalid style values or changed theme");
        }
        if n > data.len() - start {
            return Err("invalid style count");
        }
        let mut styles = Vec::with_capacity(n);
        let mut at = start + n;
        let mut hi_used = 0;
        let mut starting_used = false;
        let conditions = if stated { 9 } else if phased { 8 } else if extended { 7 } else { 5 };
        let fields = if extended { STYLE_FIELDS as usize } else { 123 };
        let stride = conditions + fields;
        for &count in &data[start..start + n] {
            let count = table_count(count)?;
            if count > (data.len() - at) / stride {
                return Err("short style records");
            }
            let mut records = Vec::with_capacity(count);
            for _ in 0..count {
                let range = if themed { TokenRange::decode(data, &mut at, token_base, colors.as_ref().map_or(0, Vec::len), &mut tokens)? } else { TokenRange::default() };
                if stride > data.len() - at { return Err("short style record"); }
                let c = &data[at..at + conditions];
                // The old rank bit is accepted only at the archive boundary.
                let legacy = !phased && c[2] >= STARTING_RANK;
                let phase = if phased {
                    match c[7] { 0.0 => 0, 1.0 => 1, 2.0 => 2, _ => return Err("invalid style phase") }
                } else { u8::from(legacy) };
                let cond = StyleCond {
                    phase,
                    req: word(c[0]),
                    forbid: word(c[1]),
                    rank: if legacy { c[2] - STARTING_RANK } else { c[2] },
                    req2: word(c[3]),
                    forbid2: word(c[4]),
                    req_container: if extended { word(c[5]) } else { 0 },
                    forbid_container: if extended { word(c[6]) } else { 0 },
                    state_eq: if stated {
                        if c[8].fract() != 0.0 || !(0.0..=u16::MAX as f64).contains(&c[8]) { return Err("invalid data-state condition"); }
                        c[8] as u16
                    } else { 0 },
                };
                if append && (((cond.req | cond.forbid) as u64 >> (ATTR_BIT0 as usize + attrs)) != 0
                    || ((cond.req2 | cond.forbid2) as u64 >> (GROUP_BIT0 as usize + groups)) != 0
                    || ((cond.req_container & 0x7fff_ffff) | cond.forbid_container) >> containers.len() != 0
                    || cond.req & cond.forbid != 0 || cond.req2 & cond.forbid2 != 0
                    || cond.req_container & cond.forbid_container != 0) {
                    return Err("invalid style predicate reference");
                }
                hi_used |= cond.req2 | cond.forbid2;
                starting_used |= cond.phase == 1;
                let mut values = [0.0; STYLE_FIELDS as usize];
                values[..fields].copy_from_slice(&data[at + conditions..at + stride]);
                records.push(StyleRecord { tokens: range, cond, props: StyleProps::decode(&values) });
                at += stride;
            }
            styles.push(records);
        }
        let mut calcs = Vec::new();
        let mut keyframes = Vec::new();
        let mut keyframe_starts = Vec::new();
        if at < data.len() {
            let c = table_count(data[at])?;
            at += 1;
            if c > (data.len() - at) / 5 {
                return Err("short calc table");
            }
            for terms in data[at..at + c * 5].as_chunks::<5>().0 {
                calcs.push(*terms);
            }
            at += c * 5;
            if at < data.len() {
                let k = table_count(data[at])?;
                keyframes.extend_from_slice(&data[at + 1..]);
                let mut q = 0;
                for _ in 0..k {
                    keyframe_starts.push(q);
                    let tracks = table_count(*keyframes.get(q).ok_or("short keyframe header")?)?;
                    q += 1;
                    for _ in 0..tracks {
                        let frames =
                            table_count(*keyframes.get(q + 2).ok_or("short keyframe track")?)?;
                        q = q.checked_add(3 + frames * 7).ok_or("keyframe overflow")?;
                        if q > keyframes.len() {
                            return Err("short keyframe data");
                        }
                    }
                }
                if q != keyframes.len() {
                    return Err("trailing keyframe data");
                }
            }
        }
        if append {
            let frames = self.keyframe_starts.len() + keyframe_starts.len();
            if frames > (255 - KF_BASE) as usize {
                return Err("too many style keyframes");
            }
            for r in styles.iter().flatten() {
                let d = &r.props;
                if d.animation as u32 >= KF_BASE + frames as u32 {
                    return Err("invalid style keyframe index");
                }
                let count = (self.calcs.len() + calcs.len()) as f64;
                if d.lengths().iter().any(|&(mode, v)| mode as u32 == U_CALC
                    && (v.fract() != 0.0 || v < 0.0 || v >= count)) {
                    return Err("invalid style calc index");
                }
            }
            // All checks precede publication. Keep old records and live IDs intact.
            if let Some(c) = colors {
                if !self.tokens.is_empty() && c != self.colors { return Err("changed append palette"); }
                self.colors = c;
            }
            self.tokens.extend(tokens);
            self.styles.extend(styles);
            self.breakpoints = Some(screens.try_into().unwrap());
            self.containers = containers;
            self.calcs.extend(calcs);
            let offset = self.keyframes.len();
            self.keyframe_starts.extend(keyframe_starts.into_iter().map(|i| offset + i));
            self.keyframes.extend(keyframes);
            // Future batches can introduce first/last/odd/empty on existing nodes.
            // Maintain these bits from the first insert, before the first such rule.
            self.hi_used |= hi_used | H_STRUCT;
            self.starting_used |= starting_used;
            return Ok(());
        }
        self.tokens = tokens;
        self.colors = colors.unwrap_or_default();
        self.styles = styles;
        self.breakpoints = Some(screens.try_into().unwrap());
        self.containers = containers;
        self.calcs = calcs;
        self.keyframes = keyframes;
        self.keyframe_starts = keyframe_starts;
        self.hi_used = hi_used;
        self.starting_used = starting_used;
        Ok(())
    }
    pub fn count(&self) -> u32 {
        self.styles.len() as u32
    }
    pub fn records(&self, id: u32) -> &[StyleRecord] {
        if id == 0 {
            return &[];
        }
        self.styles
            .get(id as usize)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }
    pub fn starting_used(&self) -> bool {
        self.starting_used
    }
    pub fn starting_on(&mut self, on: bool) {
        self.starting_mode = on;
    }
    pub fn kf_start(&self, k: u32) -> i32 {
        self.keyframe_starts
            .get(k as usize)
            .map(|&i| i as i32)
            .unwrap_or(-1)
    }
    pub fn kf_at(&self, j: u32) -> f64 {
        self.keyframes.get(j as usize).copied().unwrap_or(0.0)
    }
    pub fn add_calc(&mut self, px: f64, pct: f64, vw: f64, vh: f64, rem: f64) -> u32 {
        let terms = [px, pct, vw, vh, rem];
        if let Some(k) = self.calcs.iter().position(|t| *t == terms) {
            return k as u32;
        }
        let k = self.calcs.len();
        self.calcs.push(terms);
        k as u32
    }
    pub fn calc_term(&self, k: u32, j: u32) -> f64 {
        self.calcs
            .get(k as usize)
            .and_then(|t| t.get(j as usize))
            .copied()
            .unwrap_or(0.0)
    }
    /// Set the theme's `focusRing` color; returns whether the color in effect changed (the caller restyles).
    pub fn set_focus_ring(&mut self, light: u32, dark: u32) -> bool {
        let old = self.focus_ring_colors();
        self.focus_ring = Some([light, dark]);
        old != [light, dark]
    }
    fn focus_ring_colors(&self) -> [u32; 2] {
        self.focus_ring.unwrap_or(FOCUS_RING_DEFAULT)
    }
    /// The `focusRing` color for the current color scheme.
    pub fn focus_ring(&self) -> u32 {
        self.focus_ring_colors()[if self.env & S_DARK != 0 { 1 } else { 0 }]
    }
    /// The host default focus ring (like the browser's `:focus-visible { outline: auto }`): a node in the focus-visible state
    /// whose resolved style has no author outline width and no ring (an explicit `outline-none` counts as written, so it turns the
    /// default off) gets a 2 px solid outline 2 px outside its border box in the `focusRing` color. An author outline color or offset
    /// alone keeps the default width and replaces only that part.
    pub fn default_focus_ring(&self, d: &mut StyleProps, state: u32) {
        if state & S_FOCUS_VISIBLE == 0 || d.mask2 & (C_OUTLINEW | C_RINGW) != 0 {
            return;
        }
        d.outline_w = FOCUS_RING_WIDTH;
        d.mask2 |= C_OUTLINEW;
        if d.mask2 & C_OUTLINEOFFSET == 0 {
            d.outline_offset = FOCUS_RING_OFFSET;
            d.mask2 |= C_OUTLINEOFFSET;
        }
        if d.mask & B_OUTLINECOLOR == 0 {
            d.outline_color = self.focus_ring();
            d.mask |= B_OUTLINECOLOR;
        }
    }
    /// Stable multiway merge: equal ranks follow the order of ids; the caller folds conditions into the state words.
    pub fn merge_all(&self, dst: &mut StyleProps, ids: &[u32], state: u32, state2: u32) {
        self.merge_container(dst, ids, state, state2, 0);
    }
    pub fn container_bits(&self, inline_size: f64) -> u32 {
        self.containers.iter().enumerate().fold(0x8000_0000, |bits, (i, size)| {
            if inline_size >= *size { bits | (1 << i) } else { bits }
        })
    }
    pub fn merge_container(&self, dst: &mut StyleProps, ids: &[u32], state: u32, state2: u32, container: u32) {
        self.merge_scoped(dst, ids, state, state2, container, 0, None);
    }
    /// `data_state`: the node's data-state value id (0 = none or a value no record names; plan S6.2 (b)).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn merge_scoped(&self, dst: &mut StyleProps, ids: &[u32], state: u32, state2: u32, container: u32, data_state: u16, palette: Option<&Palette>) {
        let mut pos = vec![0; ids.len()];
        // the rank of the record that last set a single corner
        let mut corner_rank = f64::NEG_INFINITY;
        loop {
            let mut best = None;
            let mut rank = (0, 0.0);
            for (s, &id) in ids.iter().enumerate() {
                if let Some(r) = self.records(id).get(pos[s]) {
                    if best.is_none() || (r.cond.phase, r.cond.rank) < rank {
                        best = Some(s);
                        rank = (r.cond.phase, r.cond.rank);
                    }
                }
            }
            let Some(s) = best else { return };
            let r = &self.records(ids[s])[pos[s]];
            pos[s] += 1;
            let c = &r.cond;
            if state & c.req == c.req
                && state & c.forbid == 0
                && state2 & c.req2 == c.req2
                && state2 & c.forbid2 == 0
                && container & c.req_container == c.req_container
                && container & c.forbid_container == 0
                && (c.state_eq == 0 || c.state_eq == data_state)
                && (c.phase == 0 || (c.phase == 1 && self.starting_mode) || (c.phase == 2 && self.ending_mode))
            {
                // Tailwind's cascade: within one variant rank the single-corner rules come after rounded-*, so a corner
                // wins over the shorthand whatever the order (merge keeps both); a higher rank's rounded-* (hover:rounded-none) is a
                // later border-radius shorthand and resets the corners that lower ranks set.
                if r.props.mask & B_RADIUS != 0 && dst.mask4 & T_RADII != 0 && c.rank > corner_rank {
                    clear_corners(dst);
                }
                if r.props.mask4 & T_RADII != 0 {
                    corner_rank = c.rank;
                }
                if r.tokens.empty() { self.merge(dst, &r.props); }
                else {
                    let mut props = r.props.clone();
                    r.tokens.resolve(&mut props, &self.tokens, &self.colors, palette, state & S_DARK != 0);
                    self.merge(dst, &props);
                }
            }
        }
    }
    pub fn combine(&mut self, ids: &[u32]) -> Result<u32, &'static str> {
        if self.styles.len() >= STYLE_CAPACITY {
            return Err("lapis: more than 65535 styles (run-time class strings)");
        }
        let mut order: Vec<StyleRecord> = Vec::new();
        // The same stable insertion sort as TS also keeps the comparison behavior with NaN ranks.
        for &id in ids {
            for r in self.records(id) {
                let mut at = order.len();
                while at > 0 && (order[at - 1].cond.phase, order[at - 1].cond.rank) > (r.cond.phase, r.cond.rank) {
                    at -= 1;
                }
                order.insert(at, r.clone());
            }
        }
        let mut merged: Vec<StyleRecord> = Vec::new();
        for r in order {
            if let Some(last) = merged.last_mut() {
                if last.cond == r.cond && last.tokens.empty() && r.tokens.empty() {
                    self.merge(&mut last.props, &r.props);
                    continue;
                }
            }
            merged.push(r);
        }
        let id = self.count();
        self.styles.push(merged);
        Ok(id)
    }
    pub fn apply_inline(
        &mut self,
        dst: &mut StyleProps,
        list: &super::extras::InlineStyle,
        early: bool,
    ) {
        for item in list.items() {
            let ov = item.prop == SV_OVERFLOWX || item.prop == SV_OVERFLOWY;
            if ov == early {
                self.apply_prop(dst, item.prop, item.mode, item.value);
            }
        }
        if !early {
            self.units(dst);
        }
    }
    /// 4 numbers per predicate, or — after a leading -5 — 5 (the fifth is a data-state value id; plan S6.2 (b)).
    pub fn register_groups(&mut self, data: &[f64]) {
        let (data, stride) = if data.first() == Some(&-5.0) { (&data[1..], 5) } else { (data, 4) };
        self.groups = data
            .chunks_exact(stride)
            .map(|g| [word(g[0]), word(g[1]), word(g[2]), word(g[3]), if stride == 5 { word(g[4]) } else { 0 }])
            .collect();
    }
    pub fn group_count(&self) -> u32 {
        self.groups.len() as u32
    }
    pub fn group_out(&self, kind: u32, marks: u32, lo: u32, hi: u32, data_state: u16) -> u32 {
        if marks == 0 {
            return 0;
        }
        let mut out = 0;
        for (k, g) in self.groups.iter().enumerate() {
            if g[0] == kind && g[1] & marks != 0 && (lo & g[2] != 0 || hi & g[3] != 0 || (g[4] != 0 && g[4] == data_state as u32)) {
                out |= 1u32.wrapping_shl(GROUP_BIT0 + k as u32);
            }
        }
        out
    }
    pub fn has_group_kind(&self, kind: u32) -> bool {
        self.groups.iter().any(|g| g[0] == kind)
    }
    pub fn screen_bits(&self, w: f64) -> u32 {
        let bp = self
            .breakpoints
            .unwrap_or([640.0, 768.0, 1024.0, 1280.0, 1536.0]);
        let mut bits = 0;
        for (k, b) in bp.into_iter().enumerate() {
            if w >= b {
                bits |= S_SM << k;
            }
        }
        bits
    }
}

use super::{tree::*};

impl Ui {
    pub fn fmax(&self, a: f64, b: f64) -> f64 {
        if a > b { a } else { b }
    }

    pub(crate) fn len_of(&self, mode: u32, v: f64, base: f64) -> f64 {
        match mode {
            LEN_PX => v,
            LEN_PCT => if !base.is_nan() { base * v } else { f64::NAN },
            m if m <= U_FIT => f64::NAN,
            _ => self.len_slow(mode, v, base),
        }
    }

    fn len_slow(&self, mode: u32, v: f64, base: f64) -> f64 {
        match mode {
            U_VW => v * self.vp_w,
            U_VH => v * self.vp_h,
            U_CALC => {
                let k = v as u32;
                let pct = self.styles.calc_term(k, 1);
                if pct != 0.0 && base.is_nan() {
                    return f64::NAN;
                }
                let mut r = self.styles.calc_term(k, 0);
                if pct != 0.0 {
                    r += pct * base;
                }
                let vw = self.styles.calc_term(k, 2);
                if vw != 0.0 {
                    r += vw * self.vp_w;
                }
                let vh = self.styles.calc_term(k, 3);
                if vh != 0.0 {
                    r += vh * self.vp_h;
                }
                let rem = self.styles.calc_term(k, 4);
                if rem != 0.0 {
                    r += rem * self.styles.font_scale();
                }
                r
            }
            _ => f64::NAN,
        }
    }

    pub(crate) fn own_font(&self, s: &StyleProps, kind: u32, fs0: f64, lh0: f64, fk0: f64) -> [f64; 3] {
        let (mut fs, mut lh) = (fs0, lh0);
        if (s.mask & B_FONT) != 0 {
            fs = s.font_size;
            lh = s.line_height;
        }
        if (s.mask2 & C_LEADING) != 0 {
            lh = if s.leading_mode as u32 == 2 { fs * s.leading } else { s.leading };
        }
        let mut wt = fk_weight(fk0);
        let mut track = fk0 as u64 & (1023 << TRACK_SHIFT);
        let mut ws = u32::from(fk_nowrap(fk0));
        let mut pre = fk_pre(fk0);
        let mut align = fk_align(fk0);
        let mut owrap = fk_owrap(fk0);
        let mut wbreak = fk_wbreak(fk0);
        let mut italic = u64::from(fk_italic(fk0));
        // Decoration propagates as in CSS: ancestors' bits OR'ed in (absolutely positioned nodes do not inherit); own none cannot remove them.
        let mut decor = if matches!(s.position as u32, POS_ABSOLUTE | POS_FIXED) { 0 } else { fk_decor(fk0) as u64 };
        if (s.mask4 & T_FONTSTYLE) != 0 {
            italic = u64::from(s.font_style != 0);
        }
        let mut family = fk_family(fk0) as u64;
        if (s.mask4 & T_FONTFAMILY) != 0 {
            family = (s.font_family as u32).min(FAMILIES - 1) as u64;
        }
        let mut clamp = fk_clamp(fk0) as u64;
        if (s.mask4 & T_LINECLAMP) != 0 {
            clamp = s.line_clamp as u64;
        }
        let mut numeric = fk_numeric(fk0) as u64;
        if (s.mask4 & T_FONTVARIANTNUMERIC) != 0 {
            numeric = s.font_variant_numeric.min(5) as u64;
        }
        if (s.mask4 & T_TEXTDECORATION) != 0 && s.text_decoration != 0 {
            decor |= 1 << (s.text_decoration.min(3) - 1);
        }
        if (s.mask & B_WEIGHT) != 0 {
            wt = s.weight as u32;
        }
        if (s.mask2 & C_WS) != 0 {
            // whitespace of the record: 0 normal, 1 nowrap, 2 pre, 3 pre-wrap, 4 pre-line
            let v = s.whitespace as u32;
            ws = u32::from(v == 1);
            pre = if v >= 2 { (v - 1).min(PRE_LINE) } else { 0 };
        } else if kind == K_INPUT || kind == K_TEXTAREA {
            // Text of inputs / textareas is user input: kept as is (browser textarea defaults to pre-wrap), soft-wrapping as before
            ws = 0;
            pre = PRE_WRAP;
        }
        if (s.mask4 & T_OVERFLOWWRAP) != 0 {
            owrap = (s.overflow_wrap as u32).min(OW_ANYWHERE);
        } else if kind == K_TEXTAREA {
            // The default of a browser: a word longer than its line would leave the box.
            owrap = OW_BREAK_WORD;
        }
        if (s.mask4 & T_WORDBREAK) != 0 {
            wbreak = (s.word_break as u32).min(WB_KEEP_ALL);
        }
        if (s.mask4 & T_LETTERSPACING) != 0 {
            track = tracking_key(s.letter_spacing as f64);
        }
        if (s.mask4 & T_TEXTALIGN) != 0 {
            align = s.text_align as u32;
        }
        let key = (wt + ws * NOWRAP_KEY + (align << ALIGN_SHIFT) + (pre << PRE_SHIFT) + (owrap << OWRAP_SHIFT) + (wbreak << WBREAK_SHIFT)) as u64
            + track
            + (italic << ITALIC_SHIFT)
            + (decor << DECOR_SHIFT)
            + (numeric << NUMERIC_SHIFT)
            + family_key(family as u32)
            + (clamp << CLAMP_SHIFT);
        [fs, lh, key as f64]
    }

    /// The size of a field's text. A textarea breaks as it is painted (`text_lines`); a one-line input skips newlines.
    pub(crate) fn field_size(&mut self, text: &[u16], width: f64, fs: f64, lh: f64, fk: f64, multiline: bool) -> [f64; 2] {
        if multiline {
            let [lines, widest] = self.text_lines(text, if width.is_finite() { width } else { f64::NAN }, fs, fk);
            return [widest.max(1.0), lines * lh];
        }
        let mut line = 0.0_f64;
        let mut at = 0;
        while at < text.len() {
            let unit = text[at];
            if unit == 10 || unit == 13 {
                at += 1;
                continue;
            }
            let end = if (0xd800..=0xdbff).contains(&unit) && text.get(at + 1).is_some_and(|v| (0xdc00..=0xdfff).contains(v)) { at + 2 } else { at + 1 };
            line += self.run_width(text, at as u32, end as u32, fs, fk);
            at = end;
        }
        [line.max(1.0), lh]
    }
}

/// Border widths `[top, right, bottom, left]`: a single-side width (`border-t-2`, mask3 bit) wins over the four-sided `border-*`,
/// whatever the class order (as on the Web, where the side rules follow the four-sided rule).
pub(crate) fn border_sides(s: &StyleProps) -> [f32; 4] {
    let side = |bit: u32, v: f32| if s.mask3 & bit != 0 { v } else { s.border_w as f32 };
    [side(M_BORDERT, s.border_t), side(M_BORDERR, s.border_r), side(M_BORDERB, s.border_b), side(M_BORDERL, s.border_l)]
}

/// The effective `pointer-events` of an element: its own value when a class or style set it (mask3 bit), else the parent's.
pub(crate) fn pointer_events_none(s: &StyleProps, parent_none: bool) -> bool {
    if s.mask3 & M_POINTEREVENTS != 0 { s.pointer_events == 1 } else { parent_none }
}

/// The effective `visibility` of an element: its own value when set (mask3 bit), else the parent's (CSS inherits it).
pub(crate) fn visibility_hidden(s: &StyleProps, parent_hidden: bool) -> bool {
    if s.mask3 & M_VISIBILITY != 0 { s.visibility == 1 } else { parent_hidden }
}

/// Paint layer of one child: negative z-index below the flow, flow children at -1, positioned children at 2 × z.
pub(crate) fn paint_key(positioned: bool, z: f32) -> i64 {
    if positioned {
        2 * z as i64
    } else {
        -1
    }
}

#[cfg(test)]
mod incremental_tests;

#[cfg(feature = "inspect")]
impl UiStyle {
    /// A registered style's unconditioned record, as registered (inspect shard only).
    pub(crate) fn inspect_base(&self, id: u16) -> Option<&StyleProps> {
        let records = self.styles.get(id as usize)?;
        records.iter().find(|r| r.cond.req | r.cond.req2 | r.cond.req_container == 0).map(|r| &r.props)
    }
}
