//! Scene command production. The transport adapter must consume commands in order (Delay
//! belongs to the immediately following command). The UI tree supplies live layout data.
pub use super::environment::Avoidance;
use super::{motion_params as motions, style::*};
use crate::wire::{BoxFlag, BoxRec, Motion, MotionKind, PaintRec};

pub const T_COLOR: u32 = 1;
pub const T_OPACITY: u32 = 2;
pub const T_SHADOW: u32 = 4;
pub const T_POSITION: u32 = 8;
pub const T_SIZE: u32 = 16;

/// What the producer asks of the compositor. The emitters below write to any `Extend<Command>`: the producer's encoder, or
/// a test's `Vec`.
#[derive(Clone)]
pub enum Command {
    Track(super::motion_tracks::Track),
    TextRun(crate::wire::TextRunRec, Vec<crate::wire::TextGlyph>),
    Animate(crate::wire::AnimateRec),
    Image(crate::wire::ImageRec),
    Anchor(crate::wire::AnchorRec),
    Sticky(crate::wire::StickyRec),
    Scroll(crate::wire::ScrollRec),
    ReleaseImage(u32),
    Glyphs(crate::wire::GlyphsRec, Vec<crate::wire::Glyph>),
    /// An inline span's (or a decorated paragraph owner's) backgrounds, decoration lines and focus rings.
    InlinePaint(crate::wire::InlinePaintRec, Vec<crate::wire::InlineShape>),
    Create(u32),
    Root(u32),
    Insert {
        id: u32,
        parent: u32,
        before: u32,
    },
    ExitLease { id: u32, ticket: u32 },
    Delay {
        id: u32,
        ms: f32,
    },
    Box(BoxRec),
    Paint(PaintRec),
    Remove {
        id: u32,
        opacity: f32,
        motion: Motion,
    },
    /// scrollTo / scrollIntoView on a scroll container with a bound value becomes a value write (smooth: 300 ms curve, no ValueEnd)
    ValueWrite {
        vid: u32,
        value: f64,
        smooth: bool,
    },
}
pub fn group_id(handle: u32) -> u32 {
    handle
}
pub fn motion_of(duration: u32, ease: u32) -> Option<Motion> {
    if duration == 0 {
        return None;
    }
    Some(motions::curve(
        duration as f64,
        if ease == 1 || ease == 3 { 0.4 } else { 0.0 },
        0.0,
        if ease == 2 || ease == 3 { 0.2 } else { 1.0 },
        1.0,
    ))
}
pub fn style_motion(s: &StyleProps) -> Option<Motion> {
    if s.ease <= 3 {
        return motion_of(s.duration, s.ease as u32);
    }
    if s.duration == 0 {
        return None;
    }
    Some(match s.ease {
        6 => motions::spring_visual(s.duration as f64, s.ex1 as f64),
        5 => motions::curve(
            s.duration as f64,
            s.ex1 as f64,
            s.ey1 as f64,
            s.ex2 as f64,
            s.ey2 as f64,
        ),
        _ => motions::curve(s.duration as f64, 0.25, 0.1, 0.25, 1.0),
    })
}
fn delay(out: &mut impl Extend<Command>, id: u32, s: &StyleProps) {
    let ms = if s.mask3 & M_DELAY != 0 { s.delay } else { 0.0 };
    if ms > 0.0 {
        out.extend([Command::Delay { id, ms }]);
    }
}
#[derive(Clone, Copy, Default)]
pub struct BoxInput {
    pub id: u32,
    pub rect: [f32; 4],
    pub text: bool,
    pub hidden: bool,
    /// Includes display:none transitions, which must be immediate.
    pub first: bool,
    pub entering: bool,
    pub avoidance: Avoidance,
    pub hit_flags: u32,
}
pub fn emit_box(out: &mut impl Extend<Command>, input: BoxInput, s: &StyleProps) {
    let BoxInput {
        id,
        rect,
        text,
        hidden,
        first,
        entering,
        avoidance, hit_flags,
    } = input;
    let t = if text {
        0
    } else {
        s.transition as u32 & (T_OPACITY | T_POSITION | T_SIZE)
    };
    let flags = hit_flags | avoidance.flags() | if !text && s.overflow_y == 2 {
        BoxFlag::Clip
    } else {
        0
    } | if !text && s.position == 4 {
        // fixed: window coordinates, outside ancestor scrolling and clipping
        BoxFlag::Fixed
    } else {
        0
    };
    let mut rec = BoxRec {
        id,
        x: rect[0],
        y: rect[1],
        w: rect[2],
        h: rect[3],
        opacity: if text {
            1.0
        } else if hidden {
            0.0
        } else {
            s.opacity as f32
        },
        flags,
        motion: Motion::default(),
    };
    let mut still = 0;
    if t & T_POSITION == 0 {
        still |= BoxFlag::NoMove;
    }
    if t & T_SIZE == 0 {
        still |= BoxFlag::InstantSize;
    }
    if t & T_OPACITY == 0 {
        still |= BoxFlag::InstantOpacity;
    }
    let motion = if t != 0 { style_motion(s) } else { None };
    if let Some(motion) = motion.filter(|_| entering && t & (T_OPACITY | T_SIZE) != 0) {
        let mut start = rec;
        if t & T_SIZE != 0 {
            start.h = 0.0;
        }
        if t & T_OPACITY != 0 {
            start.opacity = 0.0;
        }
        out.extend([Command::Box(start)]);
        delay(out, id, s);
        rec.motion = motion;
        rec.flags |= still | BoxFlag::NoMove;
    } else if let Some(motion) = motion.filter(|_| !first) {
        delay(out, id, s);
        rec.motion = motion;
        rec.flags |= still;
    }
    out.extend([Command::Box(rec)]);
}
pub fn emit_paint(
    out: &mut impl Extend<Command>,
    id: u32,
    s: &StyleProps,
    first: bool,
    inherited_color: u32,
) {
    let sides = super::style::border_sides(s);
    let bw = sides.iter().copied().fold(0.0, f32::max);
    let uniform = sides.iter().all(|&b| b == sides[0]);
    let bc = if bw > 0.0 {
        s.border_color
    } else {
        0
    };
    let bg = s.bg;
    let mut rw = s.ring_w;
    let mut rc = if rw > 0.0 { s.ring_color } else { 0 };
    let mut ro = if rw > 0.0 { s.ring_offset_w } else { 0.0 };
    let mut roc = if rw > 0.0 && ro > 0.0 {
        s.ring_offset_color
    } else {
        0
    };
    if (rw <= 0.0 || rw.is_nan()) && s.outline_w > 0.0 {
        rw = s.outline_w;
        rc = if s.mask & B_OUTLINECOLOR != 0 {
            s.outline_color
        } else if s.mask & B_COLOR != 0 {
            s.color
        } else {
            inherited_color
        };
        ro = s.outline_offset;
        roc = 0;
    }
    // single corners: a written corner wins over radius; four equal corners travel as radius alone
    let radii = super::style::corner_radii(s);
    let round = radii.iter().all(|&r| r == radii[0]);
    if first && bg == 0 && bw == 0.0 && s.shadow == 0 && radii.iter().all(|&r| r == 0.0) && rw == 0.0 {
        return;
    }
    let anim = if first {
        0
    } else {
        s.transition as u32 & (T_COLOR | T_SHADOW)
    };
    let motion = if anim != 0 { style_motion(s) } else { None };
    let a = if motion.is_some() { anim } else { 0 };
    if motion.is_some() {
        delay(out, id, s);
    }
    let (sc, sx, sy, sb, ss) = match s.shadow {
        1 => (0x0000000d, 0.0, 1.0, 2.0, 0.0),
        2 => (0x0000001a, 0.0, 4.0, 6.0, -1.0),
        // 3 = SHADOW_CUSTOM (inline style). shadow-lg / xl / 2xl (Tailwind v3): one layer only, so the
        // two-layer lg / xl keep their first (dominant) layer, like md; 2xl is a single layer.
        4 => (0x0000001a, 0.0, 10.0, 15.0, -3.0),
        5 => (0x0000001a, 0.0, 20.0, 25.0, -5.0),
        7 => (0x0000000d, 0.0, 1.0, 1.0, 0.0),
        6 => (0x00000040, 0.0, 25.0, 50.0, -12.0),
        3 => (
            s.shadow_color,
            s.shadow_x,
            s.shadow_y,
            s.shadow_blur,
            s.shadow_spread,
        ),
        _ => (0, 0.0, 0.0, 0.0, 0.0),
    };
    out.extend([Command::Paint(PaintRec {
        id,
        background: bg,
        borderColor: bc,
        borderWidth: bw,
        // unequal corners: radius is the largest (as borderWidth with single sides); the corners below are what is drawn
        radius: radii.iter().copied().fold(0.0, f32::max),
        shadowColor: sc,
        shadowX: sx as f32,
        shadowY: sy as f32,
        shadowBlur: sb as f32,
        shadowSpread: ss as f32,
        ringColor: rc,
        ringWidth: rw as f32,
        ringOffset: ro as f32,
        ringOffsetColor: roc,
        anim: a,
        motion: motion.unwrap_or_default(),
        // single sides: all four 0 = every side is borderWidth
        borderTop: if uniform { 0.0 } else { sides[0] },
        borderRight: if uniform { 0.0 } else { sides[1] },
        borderBottom: if uniform { 0.0 } else { sides[2] },
        borderLeft: if uniform { 0.0 } else { sides[3] },
        // single corners: all four 0 = every corner is radius (unequal corners are never all 0)
        radiusTopLeft: if round { 0.0 } else { radii[0] },
        radiusTopRight: if round { 0.0 } else { radii[1] },
        radiusBottomRight: if round { 0.0 } else { radii[2] },
        radiusBottomLeft: if round { 0.0 } else { radii[3] },
    })]);
}
/// Remove a group at once (no exit animation; animated exits are built from `Removed::style`).
pub fn remove(out: &mut impl Extend<Command>, handle: u32) {
    out.extend([Command::Remove {
        id: group_id(handle),
        opacity: 1.0,
        motion: Motion::default(),
    }]);
}
/// Keep a group alive until already-emitted finite exit tracks complete.
/// The caller passes zero if Presence has already observed that animation's completion.
pub fn remove_after_exit(out: &mut impl Extend<Command>, handle: u32, remaining_ms: f32) {
    let id = group_id(handle);
    if remaining_ms > 0.0 {
        out.extend([Command::Delay {
            id,
            ms: remaining_ms,
        }]);
        out.extend([Command::Remove {
            id,
            opacity: 0.0,
            motion: motions::curve(1.0, 0.0, 0.0, 1.0, 1.0),
        }]);
    } else {
        out.extend([Command::Remove {
            id,
            opacity: 1.0,
            motion: Motion {
                kind: MotionKind::None,
                ..Motion::default()
            },
        }]);
    }
}

/// Starting-style geometry precedes the final transition; translate is relative
/// to the final layout's transform, not an additional compositor translation.
pub fn emit_starting_box(
    out: &mut impl Extend<Command>,
    input: BoxInput,
    start: &StyleProps,
    end: &StyleProps,
) {
    let mut rect = input.rect;
    rect[0] += (start.tx - end.tx) as f32;
    rect[1] += (start.ty - end.ty) as f32;
    let mut style = start.clone();
    style.overflow_y = end.overflow_y;
    emit_box(
        out,
        BoxInput {
            rect,
            first: true,
            entering: false,
            ..input
        },
        &style,
    );
    emit_box(
        out,
        BoxInput {
            first: false,
            entering: false,
            ..input
        },
        end,
    );
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ImageRect {
    pub dest: [f32; 4],
    pub clip: [f32; 4],
}
/// `padding` is already resolved by layout (top/right/bottom/left).
pub fn image_rect(
    size: [f32; 2],
    padding: [f32; 4],
    border: [f32; 4],
    natural: [f32; 2],
    fit: u8,
) -> Option<ImageRect> {
    let [pt, pr, pb, pl] = padding;
    let [bt, br, bb, bl] = border;
    let cx = pl + bl;
    let cy = pt + bt;
    let cw = size[0] - pl - pr - bl - br;
    let ch = size[1] - pt - pb - bt - bb;
    if cw <= 0.0 || cw.is_nan() || ch <= 0.0 || ch.is_nan() {
        return None;
    }
    let [nw, nh] = natural;
    let (mut dx, mut dy, mut dw, mut dh) = (cx, cy, cw, ch);
    if fit != 0 {
        let sx = cw / nw;
        let sy = ch / nh;
        let mut k = 1.0;
        if fit == 1 || fit == 4 {
            k = if sx < sy { sx } else { sy };
        } else if fit == 2 {
            k = if sx > sy { sx } else { sy };
        }
        if fit == 4 && k > 1.0 {
            k = 1.0;
        }
        dw = nw * k;
        dh = nh * k;
        dx = cx + (cw - dw) / 2.0;
        dy = cy + (ch - dh) / 2.0;
    }
    Some(ImageRect {
        dest: [dx, dy, dw, dh],
        clip: [cx, cy, cx + cw, cy + ch],
    })
}
/// Resolve scrollIntoView along one axis after layout, including border and
/// nearest alignment for an element larger than its viewport.
pub fn reveal(
    current: f64,
    position: f64,
    length: f64,
    size: f64,
    border: [f64; 2],
    mode: u32,
    max: f64,
) -> f64 {
    let view = size - border[0] - border[1];
    let top = position + current - border[0];
    let target = match mode {
        0 => top,
        1 => top + length / 2.0 - view / 2.0,
        2 => top + length - view,
        _ => {
            // CSSOM `nearest`: nothing when both edges are out, or both in; else the nearer alignment.
            let (before, after) = (top < current, top + length > current + view);
            if before == after {
                current
            } else if (before && length <= view) || (after && length > view) {
                top
            } else {
                top + length - view
            }
        }
    };
    super::hit_test::clamp_scroll(target, max)
}

/// Explicit scene diagnostics, detached from the live frame queue.
pub struct Dump {
    records: Vec<Vec<u32>>,
}
impl Dump {
    pub fn new(tx: &crate::transport::Transaction) -> Self {
        Self { records: tx.debug_records().filter(|r| r[0] as u16 as u32 != crate::wire::Op::UploadIcons).collect() }
    }
    pub fn count(&self) -> usize {
        self.records.len()
    }
    pub fn word(&self, record: usize, word: usize) -> Option<u32> {
        self.records.get(record)?.get(word).copied()
    }
    pub fn float(&self, record: usize, word: usize) -> Option<f32> {
        self.word(record, word).map(f32::from_bits)
    }
}
