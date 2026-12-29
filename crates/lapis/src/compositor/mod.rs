//! The compositor thread (T0): a retained group tree. At the start of each frame it applies the published transactions atomically,
//! advances animations and scrolling, walks the tree from the root into a draw list for the backend, and publishes presented state.
//!
//! One frame: apply every queued FrameCommit in order → handle input (wheel) → advance animations, scroll momentum and exits → walk the
//! tree into the draw list (scene.rs) → backend draws → publish presented state by seqlock → events (Frame, AnimationEnd, Scroll, Removed).
//!
//! A group maps to an internal node by slot (low 24 bits of its id). Removal unmaps at once (the UI worker may reuse the slot of this id
//! immediately, with a different generation); a node with an exit animation stays in the tree until the animation ends. Node number
//! allocation (free stack, iteration by number) is deterministic, so event order is too.
//!
//! Node memory: a Node keeps only the tree, box, common paint, presented state and the resting value of each channel (at most 200 bytes).
//! Moving channels live in an on-demand, pooled AnimBlock; text, scroll, anchor, image, shadow and ring each live in their own
//! Option<Box<…>>. advance visits only the nodes on the busy list (AnimBlock / PaintBlock, momentum, scroll containers, exiting), sorted
//! by node number, so events come in the order of a scan over all nodes. Geometry is stored as f32 (all of it comes from f32 in commands, so it is
//! exact). LAPIS_MEM_STATS=1 prints memory statistics before the thread stops (Comp::mem_stats).

use crate::anchor;
use crate::anim::{cubic, Chan};
use crate::atlas::{bold_offset, Atlas, Entry, ICON_KEY, MAX_ICON_SIZE_KEY, OBLIQUE_KEY};
use crate::backend::{Backend, Resources};
use crate::color;
use crate::fontdata::GLYPH_COUNT;
use crate::images::Images;
use crate::num::{fmax, fmin, max32, min32};
use crate::path_node::{ClipBlock, PathBlock};
use crate::scene::{any_round, fit_radii, uniform, ClipState, FrameBuilder, Radii};
use crate::transport::Side;
use crate::text_resources;
use crate::gesture::{Binding as GestureBinding, Cand, Gestures, Out as GestureOut};
use crate::values::{ValueTable, Writer};
use crate::wire::*;

pub(crate) mod editable;
mod input;
pub(crate) use input::WheelDisposition;
mod pointer;
mod render;
mod slots;
mod transaction;

/// Pixel snapping. At fractional scales (1.25, 1.5 …) a 1 logical px border is 1.25 / 1.5 device pixels, and box edges fall inside pixels and blur after antialiasing.
/// Same as Chromium (border width: less than 1 device px becomes 1, otherwise round down; box: round each edge to a device pixel on its own,
/// so adjacent boxes neither gap nor overlap) and WPF's SnapsToDevicePixels. Used only when the scale is not an integer ([`active`]): at integer
/// scales frames are unchanged (animation, scrolling and percentage layout can produce fractions, which are not snapped then). Coordinates are device pixels (scale and element zoom applied).
pub mod snap {
    /// Whether to snap at this scale: only when it is not an integer.
    pub fn active(scale: f64) -> bool {
        scale.is_finite() && scale > 0.0 && scale.fract() != 0.0
    }

    /// One edge of a box: round to a device pixel (same rounding as clip rects, (v + 0.5).floor()).
    pub fn edge(v: f32) -> f32 {
        (v + 0.5).floor()
    }

    /// Device pixel width of a border (also ring width and offset): 0 stays 0; less than 1 becomes 1; otherwise round down.
    pub fn border(w: f32) -> f32 {
        if w <= 0.0 || w.is_nan() {
            0.0
        } else if w < 1.0 {
            1.0
        } else {
            w.floor()
        }
    }
}

const LIVE: u32 = 1;
const CLIP: u32 = 2;
const EXITING: u32 = 4;
const SCROLL: u32 = 8;
const HAS_BOX: u32 = 16;
const HAS_PAINT: u32 = 64;
const HAS_GLYPHS: u32 = 128;
/// Listed in Comp::busy (advance visits only these): AnimBlock / PaintBlock, momentum, scroll container, exiting, unfinished finite keyframes.
const BUSY: u32 = 256;
/// Has unfinished finite keyframe tracks (advance watches for their end to send AnimationEnd).
const KEYS: u32 = 512;
/// BoxFlag::Fixed: x / y are window coordinates; drawing starts from the root origin with the whole target's clip, ignoring ancestor translation, scroll and clip.
const FIXED: u32 = 1024;
const DOCK: u32 = 2048;
const AVOID_SCROLL: u32 = 4096;
const HIT_THROUGH: u32 = 8192;
const INERT: u32 = 16384;
/// BoxFlag::Wheel: a wheel listener on this node; wheels on its subtree ask the UI first.
const WHEEL: u32 = 32768;
mod environment;

// Paint transition channels (indices into PaintBlock chans): 8 colors of 4 components each (premultiplied OKLab), then shadow and ring geometry.
const G_BG: u32 = 0;
const G_BORDER: u32 = 1;
const G_TEXT: u32 = 2;
const G_SHADOW: u32 = 3;
const G_RING: u32 = 4;
const G_RING_OFFSET: u32 = 5;
/// Path fill and stroke colors (ColorSlot Fill / Stroke).
const G_FILL: u32 = 6;
const G_STROKE: u32 = 7;
const COLOR_GROUPS: u32 = 8;
const P_SHX: u32 = 32;
const P_SHY: u32 = 33;
const P_BLUR: u32 = 34;
const P_SPREAD: u32 = 35;
const P_RINGW: u32 = 36;
const P_RINGOFF: u32 = 37;
const PAINT_CHANS: u32 = 38;
const PROPS: usize = Prop::Count as usize;

const DEFAULT_FRICTION: f64 = 0.135;

struct PaintBlock {
    targets: [u32; COLOR_GROUPS as usize], // Target of each color (used directly on arrival: bit-identical to the command value)
    chans: [Chan; PAINT_CHANS as usize],
    /// Colors waiting to send AnimationEnd for AnimateColor (bit g): sent and cleared when all four components of the color stop.
    notify: u32,
}

/// One keyframe track (Loop or Keyframes). Loop: iterations 0, direction Normal, fill None, delay 0, computed by its own formula.
/// ValueKeyframes of the value table (values.rs) uses it too.
pub(crate) struct Track {
    pub(crate) start: f64,
    pub(crate) period: f64,
    pub(crate) flags: u32,
    pub(crate) keys: Vec<LoopKey>,
    pub(crate) iterations: f64,
    pub(crate) delay: f64,
    pub(crate) direction: u32,
    pub(crate) fill: u32,
    /// Finite, and AnimationEnd not sent yet.
    pub(crate) pending: bool,
}

/// Keyframe value at directed progress u (Bezier of the earlier frame between two frames; shared by Loop / Keyframes and the value table).
pub(crate) fn sample_keys(keys: &[LoopKey], u: f64) -> f32 {
    let u = u as f32;
    let count = keys.len();
    let mut v = keys[0].value;
    let mut i = 0;
    while i + 1 < count {
        let a = &keys[i];
        let b = &keys[i + 1];
        if u >= b.offset && i + 2 < count {
            i += 1;
            continue;
        }
        let span = b.offset - a.offset;
        let local = if span > 0.0 { (u - a.offset) / span } else { 1.0 };
        let k = cubic(a.x1, a.y1, a.x2, a.y2, local.clamp(0.0, 1.0));
        v = a.value + (b.value - a.value) * k;
        break;
    }
    v
}

impl Track {
    #[inline]
    fn plain(&self) -> bool {
        self.iterations == 0.0 && self.delay == 0.0 && self.direction == KeyDirection::Normal
    }

    /// Directed progress (0..1) at time now; None when the track has no effect (during delay without Backwards, after the end without Forwards).
    pub(crate) fn progress(&self, now: f64) -> Option<f64> {
        let period = self.period;
        let e = now - self.start;
        if self.plain() {
            return Some((e - (e / period).floor() * period) / period);
        }
        let e = e - self.delay;
        let (iter, u) = if e < 0.0 {
            if (self.fill & KeyFill::Backwards) == 0 {
                return None;
            }
            (0.0, 0.0)
        } else if self.iterations > 0.0 && e >= self.iterations * period {
            if (self.fill & KeyFill::Forwards) == 0 {
                return None;
            }
            // Finished: stop at the end of the last iteration (for an integer count, 1 of iteration n − 1; otherwise the fraction of iteration ⌊n⌋).
            let p = self.iterations;
            let i = p.floor();
            if p - i == 0.0 {
                (i - 1.0, 1.0)
            } else {
                (i, p - i)
            }
        } else {
            let i = (e / period).floor();
            (i, fmin(1.0, (e - i * period) / period))
        };
        let odd = (iter as u64) % 2 == 1;
        let rev = match self.direction {
            KeyDirection::Reverse => true,
            KeyDirection::Alternate => odd,
            KeyDirection::AlternateReverse => !odd,
            _ => false,
        };
        Some(if rev { 1.0 - u } else { u })
    }

    pub(crate) fn ended(&self, now: f64) -> bool {
        self.iterations > 0.0 && now - self.start - self.delay >= self.iterations * self.period
    }
}

/// Decay has a meaning only in Animate: transitions elsewhere treat it as None.
#[inline]
fn plain_motion(m: Motion) -> Motion {
    if m.kind == MotionKind::Decay {
        Motion { kind: MotionKind::None, ..m }
    } else {
        m
    }
}

/// Moving property channels (on demand, taken from a pool in Comp and returned when all rest), sorted by property number. Resting channels are not here: the value is in the Node
/// (translate, scale, opacity, rotation as f32; scroll as f64 in ScrollBlock; the clip channel needs no value at rest). The one exception: a channel resting on a value that f32 cannot hold
/// (e.g. an exit target of "current target + offset") stays here (at rest, not advanced) and reads back as the exact f64, so storing f32 changes no frame.
struct AnimBlock {
    chans: Vec<(u32, Chan)>,
}

impl Default for AnimBlock {
    /// Most animations move one or two channels (X and Y for position translation; colors are in PaintBlock): reserve 2 (a growing Vec would start at 4).
    fn default() -> Self {
        AnimBlock { chans: Vec::with_capacity(2) }
    }
}

impl AnimBlock {
    #[inline]
    fn get(&self, p: u32) -> Option<&Chan> {
        self.chans.iter().find(|e| e.0 == p).map(|e| &e.1)
    }

    fn upsert(&mut self, p: u32, c: Chan) {
        match self.chans.iter().position(|e| e.0 >= p) {
            Some(i) if self.chans[i].0 == p => self.chans[i].1 = c,
            Some(i) => self.chans.insert(i, (p, c)),
            None => self.chans.push((p, c)),
        }
    }

    fn remove(&mut self, p: u32) {
        if let Some(i) = self.chans.iter().position(|e| e.0 == p) {
            self.chans.remove(i);
        }
    }
}

/// Text (SetGlyphs / SetTextRun): only text nodes have it. Text color is a paint transition group and stays in Node.
struct TextBlock {
    glyphs: Vec<Glyph>,
    /// Glyph run of a platform font (SetTextRun).
    #[cfg(lapis_text)]
    runs: Vec<TextGlyph>,
    font: u32,
    font_size: f32,
}

/// Scroll: a Scrollable container, or a group whose scroll channel is animated away from 0 (the resting scroll value is here, f64: wheel deltas are f64).
struct ScrollBlock {
    overlap: f64,
    reveal: Option<(u64, u32)>,
    manual: bool,
    x: f64,
    y: f64,
    prev_x: f32,
    prev_y: f32,
    content_w: f32,
    content_h: f32,
    lock: u32,
    friction: f64,
    axes: [input::Axis; 2],
    last_wheel: f64,
}

impl ScrollBlock {
    fn new() -> Box<ScrollBlock> {
        Box::new(ScrollBlock { overlap: 0., reveal: None, manual: false, x: 0.0, y: 0.0, prev_x: 0.0, prev_y: 0.0, content_w: 0.0, content_h: 0.0, lock: 0, friction: DEFAULT_FRICTION, axes: Default::default(), last_wheel: 0.0 })
    }
}

/// Anchoring (only when Anchor has anchor ≠ 0).
#[derive(Default)]
struct AnchorBlock {
    anchor: u32,
    mode: u32,
    gap: f32,
    pad: f32,
    rect: [f32; 4],
    /// The side last sent to the UI thread (AnchorSide).
    reported: Option<u32>,
    sticky: Option<StickyRec>,
}

/// Image (only when SetImage has image ≠ 0).
struct ImageBlock {
    image: u32,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
    cx0: f32,
    cy0: f32,
    cx1: f32,
    cy1: f32,
}

/// Shadow and ring (no block when all are 0: 0 means not drawn).
#[derive(Default)]
struct Deco {
    shadow_color: u32,
    ring_color: u32,
    ring_offset_color: u32,
    scalars: [f32; (PAINT_CHANS - P_SHX) as usize],
    /// Border width per side [top, right, bottom, left] (borderTop… in SetPaint); all 0 = all four sides are Node.border_width.
    border_sides: [f32; 4],
    /// Corner radii [top-left, top-right, bottom-right, bottom-left] (radiusTopLeft… in SetPaint); all 0 = all four are Node.radius.
    radii: [f32; 4],
}

/// One group of the compositor (resident: tree, box, common paint, presented state and resting channel values; the rest goes into on-demand blocks by kind).
/// Geometry and paint keep the f32 of the commands.
#[derive(Default)]
struct Node {
    parent: u32,
    first: u32,
    last: u32,
    next: u32,
    prev: u32,
    id: u32,
    flags: u32,
    frame: u32,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    background: u32,
    border_color: u32,
    text_color: u32,
    border_width: f32,
    radius: f32,
    sx: f32,
    sy: f32,
    sw: f32,
    sh: f32,
    ssx: f32,
    ssy: f32,
    sop: f32,
    // Resting channel values (when not in AnimBlock)
    rest_transform: [f32; Prop::Opacity as usize + 1],
    rest_rot: f32,
    deco: Option<Box<Deco>>,
    text: Option<Box<TextBlock>>,
    scroll: Option<Box<ScrollBlock>>,
    anchor: Option<Box<AnchorBlock>>,
    image: Option<Box<ImageBlock>>,
    paint: Option<Box<PaintBlock>>,
    loops: Option<Box<[Option<Track>; PROPS]>>,
    anim: Option<Box<AnimBlock>>,
    /// Path (SetPath)
    path: Option<Box<PathBlock>>,
    /// Clip path (SetClip): the group and its subtree are drawn into a layer first, and the layer is multiplied by the path's coverage.
    clip_path: Option<Box<ClipBlock>>,
}

type AnimPool = Vec<Box<AnimBlock>>;

impl Node {
    fn new(id: u32) -> Node {
        let mut rest_transform = [0.; Prop::Opacity as usize + 1];
        for p in [Prop::ScaleX, Prop::ScaleY, Prop::Opacity] { rest_transform[p as usize] = 1.; }
        Node { id, flags: LIVE, rest_transform, ..Default::default() }
    }

    #[inline]
    fn fw(&self) -> f64 {
        self.w as f64
    }

    #[inline]
    fn fh(&self) -> f64 {
        self.h as f64
    }

    /// Whether it belongs on Comp::busy this frame (advance visits only these).
    #[inline]
    fn needs_busy(&self) -> bool {
        self.anim.is_some() || self.paint.is_some() || (self.flags & (SCROLL | EXITING | KEYS)) != 0
    }

    // ───── Property channels ─────

    /// Value of channel p when it is not in AnimBlock.
    #[inline]
    fn rest_value(&self, p: u32) -> f64 {
        match p {
            Prop::X..=Prop::Opacity => self.rest_transform[p as usize] as f64,
            Prop::Rotate => self.rest_rot as f64,
            Prop::ScrollX => self.scroll.as_ref().map_or(0.0, |s| s.x),
            Prop::ScrollY => self.scroll.as_ref().map_or(0.0, |s| s.y),
            Prop::ClipW => self.fw(),
            // Trim and dash offset (resting values 0 / 1 / 0 without a path)
            Prop::StrokeStart => self.path.as_ref().map_or(0.0, |b| b.rest_start as f64),
            Prop::StrokeEnd => self.path.as_ref().map_or(1.0, |b| b.rest_end as f64),
            Prop::DashOffset => self.path.as_ref().map_or(0.0, |b| b.rest_dash as f64),
            _ => self.fh(),
        }
    }

    /// Full state of channel p (a copy; write it back with put).
    fn chan(&self, p: u32) -> Chan {
        if let Some(c) = self.anim.as_ref().and_then(|b| b.get(p)) {
            return *c;
        }
        let mut c = Chan::default();
        c.rest(self.rest_value(p));
        c
    }

    #[inline]
    fn value(&self, p: u32) -> f64 {
        match self.anim.as_ref().and_then(|b| b.get(p)) {
            Some(c) => c.value,
            None => self.rest_value(p),
        }
    }

    #[inline]
    fn active(&self, p: u32) -> bool {
        self.anim.as_ref().is_some_and(|b| b.get(p).is_some_and(|c| c.active()))
    }

    /// Store a resting value back into the node; false when f32 cannot hold it exactly (the channel stays in AnimBlock).
    fn store_rest(&mut self, p: u32, v: f64) -> bool {
        match p {
            Prop::ClipW | Prop::ClipH => true,
            Prop::ScrollX | Prop::ScrollY => {
                if self.scroll.is_none() {
                    if v.to_bits() == 0 {
                        return true;
                    }
                    self.scroll = Some(ScrollBlock::new());
                }
                let s = self.scroll.as_mut().unwrap();
                if p == Prop::ScrollX {
                    s.x = v;
                } else {
                    s.y = v;
                }
                true
            }
            _ => {
                let f = v as f32;
                if (f as f64).to_bits() != v.to_bits() {
                    return false;
                }
                match p {
                    Prop::X..=Prop::Opacity => self.rest_transform[p as usize] = f,
                    Prop::StrokeStart | Prop::StrokeEnd | Prop::DashOffset => {
                        let rest = if p == Prop::StrokeEnd { 1.0 } else { 0.0 };
                        if self.path.is_none() && f == rest {
                            return true;
                        }
                        let b = self.path.get_or_insert_with(Default::default);
                        match p {
                            Prop::StrokeStart => b.rest_start = f,
                            Prop::StrokeEnd => b.rest_end = f,
                            _ => b.rest_dash = f,
                        }
                    }
                    _ => self.rest_rot = f,
                }
                true
            }
        }
    }

    /// Set channel p to c: moving goes into AnimBlock (taking one from the pool if needed), resting goes back into the node.
    fn put(&mut self, pool: &mut AnimPool, p: u32, c: Chan) {
        if !c.active() && self.store_rest(p, c.value) {
            if let Some(b) = self.anim.as_mut() {
                b.remove(p);
            }
            return;
        }
        self.anim.get_or_insert_with(|| pool.pop().unwrap_or_default()).upsert(p, c);
    }

    #[inline]
    fn rest(&mut self, pool: &mut AnimPool, p: u32, v: f64) {
        let mut c = Chan::default();
        c.rest(v);
        self.put(pool, p, c);
    }

    /// Move channel p from its current value and velocity to target by m, starting after delay ms (delay = 0 is Chan::start).
    #[inline]
    fn start_d(&mut self, pool: &mut AnimPool, p: u32, target: f64, m: &Motion, delay: f64) {
        let mut c = self.chan(p);
        c.start_after(target, m, delay, 0.0);
        self.put(pool, p, c);
    }

    // ───── Paint ─────

    fn color_field(&self, g: u32) -> u32 {
        match g {
            G_BG => self.background,
            G_BORDER => self.border_color,
            G_TEXT => self.text_color,
            G_SHADOW => self.deco.as_ref().map_or(0, |d| d.shadow_color),
            G_RING => self.deco.as_ref().map_or(0, |d| d.ring_color),
            G_FILL => self.path.as_ref().map_or(0, |b| b.fill),
            G_STROKE => self.path.as_ref().map_or(0, |b| b.stroke),
            _ => self.deco.as_ref().map_or(0, |d| d.ring_offset_color),
        }
    }

    /// Border widths [top, right, bottom, left] (logical pixels): per side if SetPaint gave them, otherwise border_width on all four.
    fn borders(&self) -> [f32; 4] {
        match self.deco.as_ref().map(|d| d.border_sides) {
            Some(b) if b != [0.0; 4] => b,
            _ => [self.border_width; 4],
        }
    }
    /// Corner radii [top-left, top-right, bottom-right, bottom-left] (logical pixels): per corner if SetPaint gave them, otherwise radius on all four.
    fn radii(&self) -> Radii {
        match self.deco.as_ref().map(|d| d.radii) {
            Some(r) if r != [0.0; 4] => r,
            _ => [self.radius; 4],
        }
    }
    fn deco_mut(&mut self) -> &mut Deco {
        self.deco.get_or_insert_with(Default::default)
    }

    fn set_color_field(&mut self, g: u32, c: u32) {
        match g {
            G_BG => self.background = c,
            G_BORDER => self.border_color = c,
            G_TEXT => self.text_color = c,
            G_FILL | G_STROKE => {
                if c == 0 && self.path.is_none() {
                    return;
                }
                let b = self.path.get_or_insert_with(Default::default);
                if g == G_FILL {
                    b.fill = c;
                } else {
                    b.stroke = c;
                }
            }
            _ => {
                if c == 0 && self.deco.is_none() {
                    return;
                }
                let d = self.deco_mut();
                match g {
                    G_SHADOW => d.shadow_color = c,
                    G_RING => d.ring_color = c,
                    _ => d.ring_offset_color = c,
                }
            }
        }
    }

    /// Stored shadow / ring geometry (mid-transition values are in PaintBlock; drawing uses scalar).
    fn scalar_field(&self, k: u32) -> f32 {
        self.deco.as_ref().map_or(0., |d| d.scalars[(k - P_SHX) as usize])
    }

    fn set_scalar_field(&mut self, k: u32, v: f32) {
        if v.to_bits() == 0 && self.deco.is_none() {
            return;
        }
        self.deco_mut().scalars[(k - P_SHX) as usize] = v;
    }

    /// Shadow / ring geometry used for drawing: the channel value if there is a PaintBlock, otherwise the stored one.
    #[inline]
    fn scalar(&self, k: u32) -> f32 {
        match self.paint.as_ref() {
            Some(pb) => pb.chans[k as usize].value as f32,
            None => self.scalar_field(k),
        }
    }

    fn ensure_paint(&mut self) {
        if self.paint.is_some() {
            return;
        }
        let mut pb = Box::new(PaintBlock { targets: [0; COLOR_GROUPS as usize], chans: [Chan::default(); PAINT_CHANS as usize], notify: 0 });
        for g in 0..COLOR_GROUPS {
            let c = self.color_field(g);
            pb.targets[g as usize] = c;
            let lab = color::to_lab(c);
            for k in 0..4 {
                pb.chans[(g * 4 + k) as usize].rest(lab[k as usize]);
            }
        }
        for k in P_SHX..PAINT_CHANS {
            pb.chans[k as usize].rest(self.scalar_field(k).into());
        }
        self.paint = Some(pb);
    }

    /// Set color g to c: m = None is immediate; otherwise each of the four components moves from its current value and velocity to c's by m (starting after delay ms).
    fn set_color(&mut self, g: u32, c: u32, m: Option<&Motion>, delay: f64) {
        let Some(m) = m else {
            self.set_color_field(g, c);
            let Some(pb) = self.paint.as_mut() else { return };
            pb.targets[g as usize] = c;
            let lab = color::to_lab(c);
            for k in 0..4 {
                pb.chans[(g * 4 + k) as usize].rest(lab[k as usize]);
            }
            return;
        };
        if self.paint.is_none() && self.color_field(g) == c {
            return;
        }
        self.ensure_paint();
        let pb = self.paint.as_mut().unwrap();
        if pb.targets[g as usize] == c {
            return;
        }
        pb.targets[g as usize] = c;
        let lab = color::to_lab(c);
        for k in 0..4 {
            let ch = &mut pb.chans[(g * 4 + k) as usize];
            let v = lab[k as usize];
            if v != ch.target {
                ch.start_after(v, m, delay, 0.0);
            }
        }
    }

    fn set_scalar(&mut self, k: u32, v: f32, m: Option<&Motion>, delay: f64) {
        let Some(m) = m else {
            self.set_scalar_field(k, v);
            if let Some(pb) = self.paint.as_mut() {
                pb.chans[k as usize].rest(v.into());
            }
            return;
        };
        if self.paint.is_none() && self.scalar_field(k) == v {
            return;
        }
        self.ensure_paint();
        let ch = &mut self.paint.as_mut().unwrap().chans[k as usize];
        if f64::from(v) != ch.target {
            ch.start_after(v.into(), m, delay, 0.0);
        }
    }

    /// Advance paint transitions; returns the colors that stopped in this step and are waiting for AnimationEnd (bit g).
    fn step_paint(&mut self, dt: f64) -> u32 {
        let mut pb = self.paint.take().unwrap();
        let mut any = false;
        let mut ended = 0;
        for g in 0..COLOR_GROUPS {
            let mut moving = false;
            let mut waiting = false;
            for k in 0..4 {
                let ch = &mut pb.chans[(g * 4 + k) as usize];
                if !ch.active() {
                    continue;
                }
                ch.step(dt);
                if ch.waiting() {
                    waiting = true;
                } else if ch.active() {
                    moving = true;
                }
            }
            if waiting && !moving {
                // All four components are still delayed: the color stays at the drawn value (bit-identical, no OKLab round trip).
                any = true;
            } else if moving || waiting {
                any = true;
                let b = (g * 4) as usize;
                self.set_color_field(g, color::from_lab(pb.chans[b].value, pb.chans[b + 1].value, pb.chans[b + 2].value, pb.chans[b + 3].value));
            } else {
                self.set_color_field(g, pb.targets[g as usize]);
                if (pb.notify & (1 << g)) != 0 {
                    ended |= 1 << g;
                }
            }
        }
        pb.notify &= !ended;
        for k in P_SHX..PAINT_CHANS {
            let ch = &mut pb.chans[k as usize];
            if ch.active() {
                ch.step(dt);
                if ch.active() {
                    any = true;
                }
            }
            self.set_scalar_field(k, ch.value as f32);
        }
        if any {
            self.paint = Some(pb);
        }
        ended
    }

    /// Loop value of property p this frame (NaN with no track, or when the track has no effect now).
    fn loop_value(&self, p: u32, now: f64) -> f32 {
        let Some(loops) = self.loops.as_ref() else { return f32::NAN };
        let Some(t) = loops[p as usize].as_ref() else { return f32::NAN };
        let Some(u) = t.progress(now) else { return f32::NAN };
        let mut v = sample_keys(&t.keys, u);
        if (t.flags & LoopFlag::RelHeight) != 0 {
            v *= self.h;
        }
        v
    }

    /// An endless track runs on this node, or waits for its delay.
    fn endless(&self) -> bool {
        self.loops.as_ref().is_some_and(|l| l.iter().flatten().any(|t| t.iterations == 0.0))
    }

    fn add_loop(&self, p: u32, now: f64) -> f32 {
        let base = self.value(p) as f32;
        let v = self.loop_value(p, now);
        if v.is_nan() {
            base
        } else {
            base + v
        }
    }

    fn mul_loop(&self, p: u32, now: f64) -> f32 {
        let base = self.value(p) as f32;
        let v = self.loop_value(p, now);
        if v.is_nan() {
            base
        } else {
            base * v
        }
    }

    fn clamp_x(&self, v: f64) -> f64 {
        let s = self.scroll.as_ref().unwrap();
        if (s.lock & ScrollFlag::LockX) != 0 {
            return 0.0;
        }
        fmax(0.0, fmin(v, fmax(0.0, s.content_w as f64 - self.fw())))
    }

    fn clamp_y(&self, v: f64) -> f64 {
        let s = self.scroll.as_ref().unwrap();
        if (s.lock & ScrollFlag::LockY) != 0 {
            return 0.0;
        }
        fmax(0.0, fmin(v, fmax(0.0, s.content_h as f64 - (self.fh() - s.overlap))))
    }

    /// k = 0 is x, 1 is y (scroll containers only).
    fn clamp_axis(&self, k: usize, v: f64) -> f64 {
        if k == 0 {
            self.clamp_x(v)
        } else {
            self.clamp_y(v)
        }
    }

    /// Clamp the resting scroll value of a scroll container (has ScrollBlock) into range.
    fn clamp_scroll(&mut self, pool: &mut AnimPool) {
        if !self.active(Prop::ScrollX) {
            let v = self.logical_scroll(0) + self.stretch(0);
            self.rest(pool, Prop::ScrollX, v);
        }
        if !self.active(Prop::ScrollY) {
            let v = self.logical_scroll(1) + self.stretch(1);
            self.rest(pool, Prop::ScrollY, v);
        }
    }

    fn exit_running(&self) -> bool {
        (0..=Prop::Opacity).any(|p| self.active(p))
    }
}

// Snapshot the parent transform before detaching. The live tree can now
// disappear or reuse its slots while this layer completes its own animation.
#[derive(Clone, Copy)]
struct RetiringLayer {
    node: u32,
    /// The parent it left, to be painted as a child of it before `next`; 0 once that parent is gone, and then it is painted over
    /// the window from where the parent was.
    parent: u32,
    next: u32,
    origin: [f32; 2],
    scale: [f32; 2],
    opacity: f32,
}

pub struct Comp {
    environment: environment::CompositorViewport,
    // Rust drops fields in declaration order. Metal device destruction drains
    // its in-flight command buffer before any retained scene resources drop.
    pub backend: Box<Backend>,
    retiring: Vec<RetiringLayer>,
    leases: Vec<ExitLeaseRec>,
    retired: Vec<u32>,
    // Extended generations are sparse. Internal node indices remain stable
    // even when an exiting node shares its slot with a newly mounted one.
    node_high: std::collections::HashMap<u32, u32>,
    value_high: std::collections::HashMap<u32, u32>,
    parked: std::collections::HashMap<u32, u64>,
    pub side: Side,
    nodes: Vec<Node>,
    free_nodes: Vec<u32>,
    /// Nodes advance visits (marked BUSY; may hold duplicates and stale entries, removed when advance sorts and dedups).
    busy: Vec<u32>,
    /// Returned AnimBlocks
    anim_pool: AnimPool,
    slot_map: Vec<u32>,
    max_slots: u32,
    root: u32,
    pub frame_no: u32,
    pub now: f64,
    pub applied_seq: u64,
    cleared: Vec<u32>,
    published: render::RowPages,
    wheel: input::WheelStream,
    wheel_motion: Motion,
    layer_dx: f32,
    layer_dy: f32,
    /// Overlays drawn on another side than last reported; sent once the frame is presented.
    sides: Vec<(u32, u32)>,
    /// The nodes with FIXED
    fixed: Vec<u32>,
    atlas: Atlas,
    images: Images,
    slots: Option<slots::SlotFrame>,
    /// The frames of the external slots drawn last
    external: slots::ExternalRevision,
    list: FrameBuilder,
    /// Path id → path (registered by UploadPath; ReleasePath drops the UI worker's reference; a group's PathBlock holds its own).
    paths: std::collections::HashMap<u32, std::sync::Arc<lapis_path::PathData>>,
    /// Gradient id → gradient (registered by UploadGradient, dropped by ReleaseGradient; a group's PathBlock holds its own).
    gradients: std::collections::HashMap<u32, std::sync::Arc<lapis_path::paint::Gradient>>,
    clip: ClipState,
    /// Platform glyph (face, glyph id) → small number used in the atlas key (from 1, < 2^17).
    #[cfg(lapis_text)]
    text_ids: std::collections::HashMap<(u32, u32, u32), u32>,
    /// Cache of whether a face is a color font (emoji).
    #[cfg(lapis_text)]
    color_faces: std::collections::HashMap<u32, bool>,
    /// Device pixels per point (2 in a Retina window; 1 without a window, when stepping and in tests; may be fractional and follows screen changes). The UI worker and the presented-state table use points;
    /// the compositor scales the whole frame when drawing.
    pub scale: f64,
    /// Pixel snapping ([`snap`]): at a non-integer scale box edges and border widths snap to device pixels; off at integer scales.
    snap: bool,
    /// Delay left by a Delay command for the next record: (id, ms); the next record clears it whatever it is.
    pre_delay: (u32, f64),
    /// Delay of the record being applied (ms; when pre_delay matched its id).
    cur_delay: f64,
    /// MotionValue table (values.rs)
    pub(crate) values: ValueTable,
    /// Last pointer position in the window (points; platform move events, used for optimistic wheel hit testing).
    #[cfg_attr(not(lapis_window), allow(dead_code))]
    pub(crate) pointer: (f64, f64),
    /// Compositor gesture recognition (gesture.rs) and the press sequence in the window (platform input is numbered in drain_input; events forwarded to the UI worker carry it).
    pub(crate) gestures: Gestures,
    /// The device of each pointer that is down (touch_sample), and the pointer of each running gesture, so
    /// GestureStart / End name the real pointer.
    pointer_devices: std::collections::HashMap<u32, u32>,
    gesture_pointers: std::collections::HashMap<u32, crate::wire::PointerDetail>,
    #[cfg(target_vendor = "apple")]
    pub(crate) effect_window: std::sync::Weak<crate::platform::Window>,
    #[cfg_attr(not(lapis_window), allow(dead_code))]
    pub(crate) press: u32,
    /// Overlay layers of text editing (selection, caret, composition underline), by node index.
    edit: crate::edit_layer::EditLayers,
    /// Backgrounds, decoration lines and focus rings of inline spans, by node index.
    inline: crate::inline_layer::InlineLayers, #[cfg(feature = "inspect")] inspect: Option<std::sync::Arc<crate::inspect::Shared>>,
    /// Whether the picture needs redrawing (an idle window VSync skips GPU submission to save CPU / GPU).
    pub(crate) dirty: bool,
    /// The frame being drawn shows an animation without an end, so the next one differs. What is not drawn does not count.
    endless: std::cell::Cell<bool>,
    /// Per-pass memoization for `project_screen` (eliminating exponential blowup on nested sticky scrollers and anchor chains).
    project_cache: std::cell::RefCell<Option<std::collections::HashMap<u32, Option<[f32; 6]>>>>,
    /// The window is minimized or covered, and nobody reads the frame back: it is not drawn, whoever draws it.
    pub(crate) hidden: bool,
    /// Early wake outside the CADisplayLink tick: consume input and transactions, but defer the Metal drawable submission to the next VSync.
    pub(crate) defer_present: bool,
    /// The window's owner waits for the picture of this size (`WindowHostEndpoint::awaited_size`): no older one is drawn, and it is not deferred.
    pub(crate) awaited: Option<u64>,
}

/// Atlas key of a platform glyph: TEXT_KEY | size key << 17 | small number (glyph keys < 2^21 and icon keys have the top bit, so no collision).
#[cfg(lapis_text)]
const TEXT_KEY: u32 = 0x40000000;

impl Comp {
    pub fn new(side: Side, backend: Box<Backend>) -> Self {
        let max_slots = side.max_slots;
        let max_values = side.max_values;
        let (w, h) = backend.size();
        let mut nodes = Vec::with_capacity(64);
        nodes.push(Node::default()); // 0 is unused
        Comp {
            environment: environment::CompositorViewport::new(side.width, side.height),
            side,
            nodes,
            free_nodes: Vec::new(),
            retiring: Vec::new(),
            leases: Vec::new(),
            retired: Vec::new(),
            node_high: Default::default(),
            value_high: Default::default(),
            parked: Default::default(),
            busy: Vec::new(),
            anim_pool: Vec::new(),
            slot_map: vec![0; max_slots as usize],
            max_slots,
            root: 0,
            frame_no: 0,
            now: 0.0,
            applied_seq: 0,
            cleared: Vec::with_capacity(64),
            published: Default::default(),
            wheel: Default::default(),
            wheel_motion: Motion { kind: MotionKind::Curve, duration: 120.0, p0: 0.0, p1: 0.0, p2: 0.2, p3: 1.0 },
            layer_dx: 0.0,
            layer_dy: 0.0,
            sides: Vec::new(),
            fixed: Vec::new(),
            atlas: Atlas::new(),
            images: Images::default(),
            slots: None,
            external: Default::default(),
            list: FrameBuilder::default(),
            paths: std::collections::HashMap::new(),
            gradients: std::collections::HashMap::new(),
            backend,
            clip: ClipState::new(w, h),
            #[cfg(lapis_text)]
            text_ids: std::collections::HashMap::new(),
            #[cfg(lapis_text)]
            color_faces: std::collections::HashMap::new(),
            scale: 1.0,
            snap: false,
            pre_delay: (0, 0.0),
            cur_delay: 0.0,
            values: ValueTable::session(max_values),
            pointer: (-1.0, -1.0),
            gestures: Gestures::default(),
            pointer_devices: Default::default(),
            gesture_pointers: Default::default(),
            #[cfg(target_vendor = "apple")]
            effect_window: Default::default(),
            press: 0,
            edit: Default::default(),
            inline: Default::default(), #[cfg(feature = "inspect")] inspect: None,
            dirty: true,
            endless: Default::default(),
            project_cache: Default::default(),
            hidden: false,
            defer_present: false,
            awaited: None,
        }
    }

    /// Screen scale at compositor start (the window's backingScaleFactor or LITH_UI_SCALE); the target is already built for it.
    pub fn init_scale(&mut self, s: f64) {
        self.scale = s;
        self.snap = snap::active(s);
    }

    pub fn teardown(&mut self) {
        if std::env::var_os("LAPIS_MEM_STATS").is_some() {
            eprintln!("{}", self.mem_stats().report());
        }
        // Release the backend on the render thread, including hidden windows.
        *self.backend = crate::backend::Backend::cpu(1, 1);
        self.nodes.clear();
        self.images.clear();
    }

    // ───────── One frame ─────────

    /// One frame (the caller does the output: checksum, PNG, events and control).
    pub fn frame(&mut self, dt: f64) {
        self.dirty = true;
        self.frame_with(dt, false, |_| true);
    }

    /// Split the elapsed gap between time at rest and the next frame. A wake just after a blink
    /// can be less than one period away. Only the frame's share advances finite motion.
    pub(crate) fn pass(&mut self, gap: f64, dt: f64) -> f64 {
        let dt = dt.min(gap);
        self.now += gap - dt;
        dt
    }

    pub(crate) fn next_blink(&self) -> Option<f64> {
        if self.hidden || !self.backend.can_draw() { return None; }
        self.edit.next_blink(self.now)
    }

    pub(crate) fn frame_with(&mut self, dt: f64, windowed: bool, present: impl FnOnce(&mut crate::backend::Backend) -> bool) -> crate::backend::FrameOutcome {
        use crate::backend::FrameOutcome;

        self.frame_no = self.frame_no.wrapping_add(1);
        self.now += dt;
        // Scroll containers are all on busy (SCROLL always carries BUSY).
        for k in 0..self.busy.len() {
            let i = self.busy[k] as usize;
            if (self.nodes[i].flags & SCROLL) != 0 {
                let (x, y) = (self.nodes[i].value(Prop::ScrollX), self.nodes[i].value(Prop::ScrollY));
                let s = self.nodes[i].scroll.as_mut().unwrap();
                s.prev_x = x as f32;
                s.prev_y = y as f32;
            }
        }
        // 1. Transactions
        if !self.apply_pending() {
            // The frame did not happen: neither has its time, or what reads the clock would jump past what steps by the frame.
            self.now -= dt;
            return FrameOutcome::Dropped;
        }
        self.sample_environment(windowed);
        self.paint_editable();
        self.validate_wheel();
        // 2. Native motion must be compared with the pre-input snapshot above.
        #[cfg(lapis_window)]
        if windowed { crate::platform::drain_input(self); }
        while let Some(e) = self.side.next_input() {
            self.input(&e);
        }
        // Value table: advance value animations → scroll containers that write advance momentum and write values back → derive values in topological order → write bound channels.
        self.values.seq = self.applied_seq as u32;
        self.values.step_values(self.now, dt / 1000.0);
        self.scroll_writers(dt / 1000.0);
        self.values.evaluate(dt / 1000.0);
        self.apply_bindings();
        self.flush_value_events();
        // 3. Animations, scrolling, exits
        let stepped = self.advance(dt / 1000.0);
        // Bindings have already replaced static channels. Infinite loops never hold a lease.
        for i in (0..self.leases.len()).rev() {
            let lease = self.leases[i];
            let n = self.lookup(lease.id);
            if n != 0 {
                let node = &self.nodes[n as usize];
                if node.exit_running() || node.active(Prop::Rotate) || node.paint.is_some() { continue; }
                self.emit(CompositorEventKind::ExitSettled, lease.id, lease.ticket as f64, 0.0);
            }
            self.leases.swap_remove(i);
            self.dirty = true;
        }
        self.avoid_keyboard();
        self.dirty |= self.edit.caret_changed(self.now);
        if stepped
            || !self.retiring.is_empty()
            || !self.leases.is_empty()
            || !self.values.is_idle()
        {
            self.dirty = true;
        }
        #[cfg(feature = "inspect")]
        {
            self.drain_inspect_inputs();
            if self.inspect.as_ref().is_some_and(|i| i.has_pending_work()) {
                self.dirty = true;
            }
        }
        let (w, h) = self.backend.size();
        let (slots, external) = slots::SlotFrame::begin(w, h);
        self.dirty |= self.external != external;
        if !self.dirty {
            return FrameOutcome::Idle;
        }
        if windowed && self.awaited.map_or(self.defer_present, |seq| self.environment.stamp.layout_epoch < seq) {
            return FrameOutcome::Dropped;
        }
        if windowed && (self.hidden || !self.backend.can_draw()) {
            // Nothing is drawn for a long time, maybe: what was removed goes now. The device keeps what it still reads.
            if !self.retired.is_empty() {
                self.reclaim_retired();
                self.backend.evict_images(&self.images);
            }
            return FrameOutcome::Dropped;
        }
        // 4. Draw
        self.clip = ClipState::new(w, h);
        self.list.begin(w,h);
        self.slots = slots;
        let candidate = lapis_host::text_edit::Candidate::begin();
        self.edit.begin_frame();
        self.endless.set(false);
        self.sides.clear();
        *self.project_cache.borrow_mut() = Some(Default::default());
        if self.root != 0 {
            self.render(self.root, 0.0, 0.0, self.scale as f32, self.scale as f32, 1.0);
        }
        for i in 0..self.retiring.len() {
            let RetiringLayer { node, origin: [x, y], scale: [sx, sy], opacity, parent, .. } = self.retiring[i];
            if parent == 0 { self.render(node, x, y, sx, sy, opacity); }
        } #[cfg(feature = "inspect")] self.inspect_overlay(windowed);
        *self.project_cache.borrow_mut() = None;
        self.edit.end_frame();
        // Keep the last successful pages until submission succeeds. A dropped
        // frame must never become the comparison base for the next publish.
        let hits = self.snapshot_rows();
        let (revision, routing, frames) = self.slots.take().map(slots::SlotFrame::finish).unwrap_or_default();
        if windowed {
            candidate.retain_geometry(self.frame_no, self.environment.stamp.layout_epoch, std::sync::Arc::new(hits.clone()),
                [self.environment.width, self.environment.height, self.scale], revision, routing);
        }
        // recycle() discards the sealed page buffers after encoding.
        #[cfg(feature = "inspect")]
        let pages = [self.list.mono_pages.len(), self.list.color_pages.len()];
        if self.backend.previous_complete() {
            self.reclaim_retired();
        }
        #[cfg(target_os = "linux")]
        if windowed {
            let env = &self.environment;
            lapis_host::session::current().set_scene(lapis_host::size_sync::Scene {
                seq: env.stamp.layout_epoch, width: env.width, height: env.height, scale: self.scale,
            });
        }
        let outcome = self.submit(frames);
        if !self.retired.is_empty() && self.backend.previous_complete() {
            self.reclaim_retired();
            self.backend.evict_images(&self.images);
        }
        // 5. Presented state
        if outcome != FrameOutcome::Submitted || !present(&mut self.backend) {
            return FrameOutcome::Dropped;
        }
        #[cfg(feature = "inspect")]
        self.inspect_resources(pages);
        self.external = external;
        candidate.submit();
        // The presenter of macOS says it itself, when the picture can be shown.
        #[cfg(not(target_vendor = "apple"))]
        if windowed { lapis_host::session::current().size_drawn(self.environment.stamp.layout_epoch); }
        self.edit.caret_submitted();
        self.publish(hits);
        self.report_sides();
        self.dirty = self.endless.get();
        FrameOutcome::Submitted
    }

    #[cfg(feature = "os-tester")]
    pub(crate) fn submitted_frame(&self) -> (u32, u64) {
        (self.frame_no, self.applied_seq)
    }

    fn submit(&mut self, external: crate::backend::ExternalFrames) -> crate::backend::FrameOutcome {
        let scene=self.list.finish(self.side.clear_color);
        #[cfg(test)]
        external_tests::before_upload();
        let mut res = Resources { mono_pages:&self.list.mono_pages,color_pages:&self.list.color_pages,atlas: &self.atlas, images: &mut self.images, external };
        let outcome = self.backend.draw(&scene, &mut res);
        self.list.recycle();
        outcome
    }

    /// Keep referenced pages alive through submission, even inside a layer.
    fn atlas_reset(&mut self) {
        self.list.seal_mono(&mut self.atlas.pixels);
        self.atlas.reset();
    }

    /// The full UI handle (slot + generation << 24) of T0 node id `id`: ids keep only its low 32 bits.
    pub(crate) fn node_handle(&self, id: u32) -> u64 {
        u64::from(id) | u64::from(self.node_high.get(&self.lookup(id)).copied().unwrap_or(0)) << 32
    }

    #[inline]
    fn emit(&self, kind: u32, id: u32, a: f64, b: f64) {
        let high = match kind {
            CompositorEventKind::ValueChange | CompositorEventKind::ValueEnd | CompositorEventKind::ValueFault =>
                self.value_high.get(&id).copied().unwrap_or(0),
            _ => (self.node_handle(id) >> 32) as u32,
        };
        self.side.emit_wide(kind, id, high, self.frame_no, self.applied_seq as u32, a, b);
    }
}


/// Memory statistics of compositor nodes: LAPIS_MEM_STATS=1 prints them to stderr before the thread stops; the unit test mem_sizes prints each struct size.
/// Blocks are counted at struct size (allocator rounding excluded); glyphs and AnimBlock channels at Vec capacity.
#[derive(Default, Debug)]
pub struct MemStats {
    pub node_size: usize,
    pub live: usize,
    pub slots: usize,
    pub text: usize,
    pub glyph_heap: usize,
    pub deco: usize,
    pub scroll: usize,
    pub anchor: usize,
    pub image: usize,
    pub paint: usize,
    pub loops: usize,
    pub anim: usize,
    pub anim_pooled: usize,
    pub anim_heap: usize,
    pub busy: usize,
    pub total: usize,
}

const SZ_TEXT: usize = core::mem::size_of::<TextBlock>();
const SZ_DECO: usize = core::mem::size_of::<Deco>();
const SZ_SCROLL: usize = core::mem::size_of::<ScrollBlock>();
const SZ_ANCHOR: usize = core::mem::size_of::<AnchorBlock>();
const SZ_IMAGE: usize = core::mem::size_of::<ImageBlock>();
const SZ_PAINT: usize = core::mem::size_of::<PaintBlock>();
const SZ_LOOPS: usize = core::mem::size_of::<[Option<Track>; PROPS]>();
const SZ_ANIM: usize = core::mem::size_of::<AnimBlock>();
const SZ_ANIM_CHAN: usize = core::mem::size_of::<(u32, Chan)>();

impl MemStats {
    pub fn report(&self) -> String {
        format!(
            "lapis mem: Node {} B; live {} / slots {} (Vec cap); text {} × {} B (glyph heap {} B); deco {} × {} B; scroll {} × {} B; anchor {} × {} B; image {} × {} B; \
             paint {} × {} B; loops {} × {} B; anim {} (+{} pooled) × {} B + {} B per chan (chan heap {} B); busy {}; total {} B, {:.1} B per live node",
            self.node_size,
            self.live,
            self.slots,
            self.text,
            SZ_TEXT,
            self.glyph_heap,
            self.deco,
            SZ_DECO,
            self.scroll,
            SZ_SCROLL,
            self.anchor,
            SZ_ANCHOR,
            self.image,
            SZ_IMAGE,
            self.paint,
            SZ_PAINT,
            self.loops,
            SZ_LOOPS,
            self.anim,
            self.anim_pooled,
            SZ_ANIM,
            SZ_ANIM_CHAN,
            self.anim_heap,
            self.busy,
            self.total,
            if self.live > 0 { self.total as f64 / self.live as f64 } else { 0.0 }
        )
    }
}

impl Comp {
    pub fn mem_stats(&self) -> MemStats {
        let mut s = MemStats { node_size: core::mem::size_of::<Node>(), slots: self.nodes.capacity(), busy: self.busy.len(), anim_pooled: self.anim_pool.len(), ..Default::default() };
        for b in &self.anim_pool {
            s.anim_heap += b.chans.capacity() * SZ_ANIM_CHAN;
        }
        for n in self.nodes.iter().skip(1) {
            if (n.flags & LIVE) == 0 {
                continue;
            }
            s.live += 1;
            if let Some(t) = n.text.as_ref() {
                s.text += 1;
                s.glyph_heap += t.glyphs.capacity() * core::mem::size_of::<Glyph>();
                #[cfg(lapis_text)]
                {
                    s.glyph_heap += t.runs.capacity() * core::mem::size_of::<TextGlyph>();
                }
            }
            s.deco += n.deco.is_some() as usize;
            s.scroll += n.scroll.is_some() as usize;
            s.anchor += n.anchor.is_some() as usize;
            s.image += n.image.is_some() as usize;
            s.paint += n.paint.is_some() as usize;
            s.loops += n.loops.is_some() as usize;
            if let Some(b) = n.anim.as_ref() {
                s.anim += 1;
                s.anim_heap += b.chans.capacity() * SZ_ANIM_CHAN;
            }
        }
        s.total = self.nodes.capacity() * s.node_size
            + s.text * SZ_TEXT
            + s.glyph_heap
            + s.deco * SZ_DECO
            + s.scroll * SZ_SCROLL
            + s.anchor * SZ_ANCHOR
            + s.image * SZ_IMAGE
            + s.paint * SZ_PAINT
            + s.loops * SZ_LOOPS
            + (s.anim + s.anim_pooled) * SZ_ANIM
            + s.anim_heap
            + self.busy.capacity() * 4;
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Snapping rules at 1 / 1.25 / 1.5 / 2: how box edges and border widths are rounded when drawn (same as paint_node).
    fn drawn_edge(scale: f64, logical: f64) -> f64 {
        let v = logical * scale;
        if snap::active(scale) { snap::edge(v as f32) as f64 } else { v }
    }
    fn drawn_border(scale: f64, logical: f64) -> f64 {
        let w = logical * scale;
        if snap::active(scale) { snap::border(w as f32) as f64 } else { w }
    }

    #[test]
    fn pixel_snap_rules() {
        // No snapping at integer scales (identity, fractional coordinates included).
        for s in [1.0, 2.0] {
            assert!(!snap::active(s));
            for v in [0.0, 3.0, 3.5, 10.25, 117.75] {
                assert_eq!(drawn_edge(s, v), v * s);
            }
            for w in [0.5, 1.0, 1.5, 2.0, 3.0] {
                assert_eq!(drawn_border(s, w), w * s);
            }
        }
        assert!(snap::active(1.25) && snap::active(1.5) && snap::active(1.75));
        assert!(!snap::active(0.0) && !snap::active(f64::NAN) && !snap::active(3.0));
        // 1.25: edges round (3 → 3.75 → 4, 13 → 16.25 → 16, 10 → 12.5 → 13); border below 1 becomes 1, otherwise rounds down.
        assert_eq!([drawn_edge(1.25, 3.0), drawn_edge(1.25, 13.0), drawn_edge(1.25, 10.0)], [4.0, 16.0, 13.0]);
        assert_eq!([drawn_border(1.25, 0.5), drawn_border(1.25, 1.0), drawn_border(1.25, 2.0), drawn_border(1.25, 3.0)], [1.0, 1.0, 2.0, 3.0]);
        // 1.5: 3 → 4.5 → 5, 13 → 19.5 → 20, 1 → 1.5 → 2; border 1 → 1.5 → 1, 2 → 3, 3 → 4.5 → 4.
        assert_eq!([drawn_edge(1.5, 3.0), drawn_edge(1.5, 13.0), drawn_edge(1.5, 1.0)], [5.0, 20.0, 2.0]);
        assert_eq!([drawn_border(1.5, 0.5), drawn_border(1.5, 1.0), drawn_border(1.5, 2.0), drawn_border(1.5, 3.0)], [1.0, 1.0, 3.0, 4.0]);
        // A 0 border stays 0 (not drawn).
        assert_eq!(snap::border(0.0), 0.0);
        assert_eq!(snap::border(-1.0), 0.0);
        // Each edge rounds on its own: the shared edge of adjacent boxes ([0, 10) and [10, 20)) lands on the same device pixel; snapped edges are integers.
        for s in [1.25, 1.5, 1.75] {
            assert_eq!(drawn_edge(s, 10.0), drawn_edge(s, 10.0));
            for v in [0.0, 0.3, 7.0, 10.0, 99.9] {
                let e = drawn_edge(s, v);
                assert_eq!(e.fract(), 0.0);
                assert!((e - v * s).abs() <= 0.5);
            }
        }
        // A 1 logical px border in a box: at 1.25 exactly one solid device pixel (edges are on whole pixels), not 1.25 translucent pixels.
        let (x0, bwid) = (drawn_edge(1.25, 3.0), drawn_border(1.25, 1.0));
        assert_eq!((x0, x0 + bwid), (4.0, 5.0));
    }

    #[test]
    fn mem_sizes() {
        let n = core::mem::size_of::<Node>();
        println!(
            "Node {} B; Chan {} B; blocks: text {} B, deco {} B, scroll {} B, anchor {} B, image {} B, paint {} B, loops {} B, anim {} B + {} B per chan",
            n,
            core::mem::size_of::<Chan>(),
            SZ_TEXT,
            SZ_DECO,
            SZ_SCROLL,
            SZ_ANCHOR,
            SZ_IMAGE,
            SZ_PAINT,
            SZ_LOOPS,
            SZ_ANIM,
            SZ_ANIM_CHAN
        );
        // Per node kind (glyphs excluded): plain = Node; card with shadow + Deco; text + TextBlock; scroll container + ScrollBlock; one moving channel + AnimBlock + capacity of 2 channels.
        println!(
            "per node: plain {} B, card with shadow {} B, text {} B, scroll container {} B, animating (1–2 chans) {} B",
            n,
            n + SZ_DECO,
            n + SZ_TEXT,
            n + SZ_SCROLL,
            n + SZ_ANIM + 2 * SZ_ANIM_CHAN
        );
        assert!(n <= 200, "Node grew past 200 B: {n}");
    }

    /// AnimBlock is sorted by property number (advance steps and sends AnimationEnd in property order).
    #[test]
    fn anim_block_sorted() {
        let mut b = AnimBlock::default();
        let mut c = Chan::default();
        c.rest(1.0);
        for p in [Prop::Opacity, Prop::X, Prop::Rotate, Prop::ScaleY, Prop::X] {
            b.upsert(p, c);
        }
        assert_eq!(b.chans.iter().map(|e| e.0).collect::<Vec<_>>(), vec![Prop::X, Prop::ScaleY, Prop::Opacity, Prop::Rotate]);
        b.remove(Prop::ScaleY);
        assert_eq!(b.chans.iter().map(|e| e.0).collect::<Vec<_>>(), vec![Prop::X, Prop::Opacity, Prop::Rotate]);
    }

    /// Resting values as f32: stored back only when exact, otherwise kept in AnimBlock (reads as the original f64).
    #[test]
    fn rest_values_exact() {
        let mut pool: AnimPool = Vec::new();
        let mut n = Node::new(1);
        n.rest(&mut pool, Prop::X, 0.25);
        assert!(n.anim.is_none());
        assert_eq!(n.value(Prop::X), 0.25);
        let v = 0.1f32 as f64 + 0.3f32 as f64; // Exit "target + offset": does not fit f32
        n.rest(&mut pool, Prop::X, v);
        assert!(n.anim.is_some());
        assert_eq!(n.value(Prop::X).to_bits(), v.to_bits());
        assert!(!n.active(Prop::X));
        n.rest(&mut pool, Prop::X, 3.0);
        assert_eq!(n.value(Prop::X), 3.0);
        assert!(n.anim.as_ref().unwrap().chans.is_empty());
        // The scroll value is f64, in ScrollBlock
        n.rest(&mut pool, Prop::ScrollY, v);
        assert_eq!(n.value(Prop::ScrollY).to_bits(), v.to_bits());
        assert!(n.scroll.is_some());
    }
}

/// Translation channel: add delta to the value (the layout position moved by −delta, the screen position does not), then animate back to 0 (starting after delay ms).
fn shift(c: &mut Chan, delta: f32, m: &Motion, delay: f64) {
    c.value += f64::from(delta);
    c.from += f64::from(delta);
    c.start_after(if c.active() { c.target } else { 0.0 }, m, delay, 0.0);
}

#[cfg(test)]
mod anchor_tests;
#[cfg(test)]
mod move_tests;
#[cfg(test)]
mod external_tests;
#[cfg(test)]
mod fixed_tests;
#[cfg(test)]
mod presented_cost_tests;
#[cfg(test)]
mod scroll_bind_tests;

#[cfg(all(test, feature = "vector"))]
mod path_tests;

#[cfg(test)]
mod placement_tests {
    use super::*;
    use crate::{transport::{Config, Transaction, Transport}};

    fn scene() -> (Transport, Comp) {
        let t = Transport::new(Config { width: 200, height: 200, max_slots: 16, ..Config::default() }).unwrap();
        let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        (t, c)
    }
    fn node(tx: &mut Transaction, id: u32, parent: u32, rect: [f32; 4]) {
        tx.create(id).unwrap();
        if parent != 0 { tx.insert(id, parent, 0).unwrap(); }
        tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
    }
    fn scroll(tx: &mut Transaction, id: u32, x: f32, y: f32) {
        for (prop, target) in [(Prop::ScrollX, x), (Prop::ScrollY, y)] {
            tx.animate(id, AnimateRec { prop, target, ..Default::default() }).unwrap();
        }
    }
    fn position(t: &Transport, id: u32) -> [f32; 2] {
        let p = t.presented(id).unwrap(); [p.x, p.y]
    }
    #[test]
    fn editable_glyphs_and_ime_are_visible_before_the_first_poll() {
        use editable::{Fragment,Root,Surfaces};
        use lapis_edit::{surface::{MainEditState,NS_NOT_FOUND},rich::Leaf,utf16};
        use std::sync::Arc;
        use parking_lot::Mutex;
        let (mut t,mut c)=scene();
        let mut tx=Transaction::new();
        node(&mut tx,1,0,[0.,0.,200.,200.]);
        node(&mut tx,2,1,[0.,0.,180.,24.]);
        tx.glyphs(2,GlyphsRec{size:16.,color:0xff,..Default::default()},&[]).unwrap();
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        let main=Arc::new(Mutex::new(MainEditState::new()));
        let source=Arc::new(Mutex::new(Surfaces{main:Some(main.clone()),..Default::default()}));
        t.frames.lock().editable=Some(source.clone());
        let sid={
            let mut m=main.lock();
            let sid=m.open_surface(vec![Leaf{id:2,block:1,text:Some(vec![]),line_break:false}],Default::default()).unwrap();
            m.activate(sid);
            let (s,core)=m.editable(sid).unwrap();
            s.layout(core,lapis_edit::geometry::monospace(&[],8.,24.,&[]));
            sid
        };
        let mut root=Root{group:1,..Default::default()};
        root.fragments.insert(2,Fragment{font:[16.,24.,400.],width:180.,x:0.,y:0.,platform:false});
        root.paragraphs.push(vec![editable::Item{node:2,line:0.,kind:editable::ItemKind::Text{advance:Some(0.)}}]);
        source.lock().roots.insert(sid,root);
        {
            let mut m=main.lock();
            m.set_marked_text(&utf16("ni"),2,0,NS_NOT_FOUND,0);
            assert_eq!(m.marked_range(),(0,2));
            assert_eq!(m.selected_range(),(2,0));
            assert_eq!(m.attributed_substring(0,2).unwrap().0,utf16("ni"));
            let before = m.surface.queries.get();
            assert!(m.first_rect(0,2).is_some());
            assert_eq!(m.surface.queries.get(), before+1);
        }
        c.frame(16.);
        assert_eq!(c.nodes[c.lookup(2) as usize].text.as_ref().unwrap().glyphs.len(),2);
        {
            let source=source.lock();
            assert_eq!((source.counters.frames,source.counters.glyph_runs,source.counters.polls),(1,1,0));
        }
        assert_eq!(t.sequence(),1);
        {
            let mut m=main.lock();
            m.unmark_text();
            assert!(m.surface_key("a","KeyA",0,lapis_edit::keymap::KeyFlavor::Other));
            assert_eq!(m.attributed_substring(0,3).unwrap().0,utf16("nia"));
        }
        c.frame(32.);
        assert_eq!(c.nodes[c.lookup(2) as usize].text.as_ref().unwrap().glyphs.len(),3);
        let source=source.lock();
        assert_eq!((source.counters.frames,source.counters.glyph_runs,source.counters.polls),(2,2,0));
        assert_eq!(t.sequence(),1);
    }

    #[test]
    fn failed_layout_keeps_scene_and_retries_deltas_with_latest_dimensions() {
        use lapis_host::metrics::MetricsSnapshot;
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 200., 200.]);
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        let mut m = MetricsSnapshot { seq: 2, width: 0., height: 100., scale: 2., ..Default::default() };
        tx.layout = Some(m);
        node(&mut tx, 2, 1, [4., 5., 20., 10.]);
        t.commit(&mut tx).unwrap();
        let now = c.now;
        assert_eq!(c.frame_with(16., false, |_| true), crate::backend::FrameOutcome::Dropped);
        assert_eq!(c.now, now, "no time has passed for it");
        assert_eq!((c.applied_seq, c.scale, c.backend.size()), (1, 1., (200, 200)));
        assert_eq!(c.lookup(2), 0);
        m.width = 150.;
        m.seq = 4;
        tx.layout = Some(m);
        t.commit(&mut tx).unwrap();
        c.frame(16.);
        assert_eq!((c.applied_seq, c.scale, c.backend.size()), (3, 2., (300, 200)));
        assert_eq!(position(&t, 2), [4., 5.]);
    }

    #[test]
    fn keyboard_dock_scroll_and_read_only_values() {
        use lapis_host::metrics::{MetricsSnapshot, KeyboardTransition};
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        let mut m = MetricsSnapshot { seq: 2, width: 390., height: 844., scale: 1.,
            safe_area: [47., 0., 34., 0.], keyboard: KeyboardTransition {
                transition_id: 1, target_bottom: 336., ..Default::default()
            }, ..Default::default() };
        tx.layout = Some(m);
        node(&mut tx, 1, 0, [0., 0., 390., 844.]);
        tx.set_root(1).unwrap();
        for (id, y, h, flags) in [(2, 750., 60., BoxFlag::KeyboardDock), (3, 10., 800., BoxFlag::KeyboardScroll)] {
            tx.create(id).unwrap();
            tx.insert(id, 1, 0).unwrap();
            tx.set_box(id, BoxRec { y, w: 390., h, flags, opacity: 1., ..Default::default() }).unwrap();
        }
        tx.scrollable(3, ScrollRec { contentW: 390., contentH: 800., ..Default::default() }).unwrap();
        const V: u32 = 6 | 1 << 24;
        tx.value_create(V, 0, 0.).unwrap();
        tx.value_bind(3, Prop::ScrollY, V).unwrap();
        node(&mut tx, 4, 3, [0., 730., 100., 20.]);
        tx.edit_layer(4, EditLayerRec { flags: EditLayerFlag::Session, caretH: 16., ..Default::default() }, &[]).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        assert_eq!(position(&t, 2)[1], 448.);
        let row = t.presented(3).unwrap();
        assert_eq!((row.h, row.scrollY), (498., 252.));
        // The app hears of the scroll that the keyboard made, as of any other.
        assert_eq!(c.debug_value(V), 252.);
        let heard: Vec<_> = std::iter::from_fn(|| t.poll()).filter(|e| e.kind == CompositorEventKind::Scroll).map(|e| (e.id, e.b)).collect();
        assert_eq!(heard, [(3, 252.)]);
        for (handle, expected) in crate::values::system_handles().into_iter().zip([47., 0., 34., 0., 336.]) {
            let id = handle.raw() as u32;
            assert_eq!(c.debug_value(id), expected);
            assert!(!c.values.create(id, 0, 1.));
            assert!(!c.values.user_begin(id, 1));
            c.values.set(id, 99., 0);
            c.values.release(id);
            assert_eq!(c.debug_value(id), expected);
        }
        m.seq = 4;
        m.keyboard.target_bottom = 0.;
        tx.layout = Some(m);
        t.commit(&mut tx).unwrap();
        c.frame(16.);
        assert_eq!(position(&t, 2)[1], 750.);
        let row = t.presented(3).unwrap();
        assert_eq!((row.h, row.scrollY), (800., 0.));
    }

    #[test]
    fn dropped_frame_preserves_presented_geometry_until_retry() {
        use crate::backend::FrameOutcome;
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [10., 20., 100., 100.]);
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        assert_eq!(position(&t, 1), [10., 20.]);
        let mut tx = Transaction::new();
        tx.set_box(1, BoxRec { x: 50., y: 30., w: 80., h: 80., opacity: 1., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap();
        let old = lapis_host::text_edit::slot();
        assert_eq!(c.frame_with(16., true, |_| {
            lapis_host::text_edit::publish_slot(lapis_host::text_edit::LithEditSlot { group: 1, visible: 1, ..Default::default() });
            false
        }), FrameOutcome::Dropped);
        assert_eq!(lapis_host::text_edit::slot(), old);
        assert_eq!(position(&t, 1), [10., 20.]);
        assert_eq!(c.frame_with(16., true, |_| true), FrameOutcome::Submitted);
        assert_eq!(position(&t, 1), [50., 30.]);
    }

    #[test]
    fn image_lease_drops_on_unmount_without_an_extra_frame() {
        let (mut t, mut c) = scene();
        #[cfg(all(target_os = "macos", feature = "gpu"))]
        if let Ok(gpu) = crate::backend::gpu::GpuBackend::new(200, 200, None) {
            c.backend = Box::new(crate::backend::Backend::gpu(gpu));
        }
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 200., 200.]);
        node(&mut tx, 2, 1, [0., 0., 16., 16.]);
        tx.set_root(1).unwrap();
        let lease = crate::image::Lease::reserve(&Default::default(), 1).unwrap();
        let weak = std::sync::Arc::downgrade(&lease);
        tx.upload_image(crate::image::Upload {
            lease, id: 1,
            image: crate::image::Decoded { width: 1, height: 1, pixels: vec![0xff00ff00] }.into(),
        }).unwrap();
        tx.set_image(2, ImageRec { image: 1, dw: 16., dh: 16., cx1: 16., cy1: 16., ..Default::default() }).unwrap();
        tx.release_image(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(16.);
        assert!(weak.upgrade().is_some());
        tx.remove(2, RemoveRec::default()).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(16.);
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn exiting_child_survives_parent_and_slot_reuse_until_fence() {
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [10., 20., 100., 100.]);
        node(&mut tx, 2, 1, [0., 0., 20., 20.]);
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        let old = c.lookup(2);
        c.remove(&RemoveRec { id: 2, scale: 1., motion: Motion {
            kind: MotionKind::Curve, duration: 100., p2: 1., p3: 1., ..Default::default()
        }, ..Default::default() });
        assert_eq!(c.retiring[0].origin, [10., 20.]);
        c.destroy(c.lookup(1));
        c.create(0x1000002);
        assert_ne!(c.lookup(0x1000002), old);
        c.frame(16.);
        assert_eq!(c.retiring[0].node, old);
        c.advance(1.);
        assert!(c.retiring.is_empty() && c.retired.contains(&old));
        assert!(!c.free_nodes.contains(&old));
        c.frame(16.);
        assert!(c.retired.is_empty());
        assert!(c.free_nodes.contains(&old));
    }

    /// Nobody sees the window: what is removed meanwhile is given back all the same.
    #[test]
    fn a_hidden_window_reclaims_removed_nodes() {
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 100., 100.]);
        node(&mut tx, 2, 1, [0., 0., 20., 20.]);
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        c.hidden = true;
        let old = c.lookup(2);
        tx.remove(2, RemoveRec::default()).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame_with(16., true, |_| panic!("presented"));
        assert!(c.retired.is_empty() && c.free_nodes.contains(&old));
    }

    #[test]
    fn invalid_anchor_preserves_original_parent_and_order() {
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        for id in 1..=4 { tx.create(id).unwrap(); }
        tx.insert(2, 1, 0).unwrap();
        tx.insert(3, 1, 0).unwrap();
        tx.set_root(1).unwrap();
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        for before in [2, 4, 15, 0x1000003] {
            tx.insert(2, 1, before).unwrap();
            t.commit(&mut tx).unwrap();
            c.frame(0.);
            assert_eq!(c.nodes[c.lookup(1) as usize].first, c.lookup(2));
            assert_eq!(c.nodes[c.lookup(2) as usize].next, c.lookup(3));
        }
        tx.insert(3, 1, 2).unwrap();
        tx.plan(crate::transport::frame::Topology {
            start: 0, moved: vec![3], handles: vec![],
        });
        t.commit(&mut tx).unwrap();
        c.frame(0.);
        assert_eq!(c.nodes[c.lookup(1) as usize].first, c.lookup(3));
        assert_eq!(c.nodes[c.lookup(3) as usize].next, c.lookup(2));
    }

    #[test]
    fn frame_commit_latency() {
        use std::time::Instant;
        for changes in [1, 1024] {
            let (mut t, mut c) = scene();
            let mut tx = Transaction::new();
            tx.create(1).unwrap();
            tx.set_root(1).unwrap();
            t.commit(&mut tx).unwrap();
            c.frame(0.);
            let mut samples = Vec::new();
            for i in 0..110 {
                for j in 0..changes {
                    tx.set_box(1, BoxRec { w: (i + j) as f32, h: 10., ..Default::default() }).unwrap();
                }
                let start = Instant::now();
                let published = t.commit(&mut tx).unwrap();
                let elapsed = start.elapsed().as_nanos();
                if i >= 10 { samples.push(elapsed); }
                assert_eq!(published, i as u64 + 2);
                c.frame(0.);
                assert_eq!(c.applied_seq, published);
                assert!(tx.is_empty());
            }
            samples.sort_unstable();
            eprintln!("frame_commit_latency rows={changes} n=100 p50={}ns p95={}ns", samples[49], samples[94]);
        }
    }

    #[test]
    fn anchored_late_target_uses_current_scroll_and_device_scale() {
        let (mut t, mut c) = scene();
        c.resize_surface(200., 200., 2.).unwrap();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 100., 100.]); tx.set_root(1).unwrap();
        // The overlay is intentionally painted before its anchor.
        node(&mut tx, 2, 1, [0., 0., 20., 10.]);
        node(&mut tx, 3, 1, [0., 0., 80., 80.]);
        node(&mut tx, 4, 3, [10., 30., 20., 10.]);
        tx.scrollable(3, ScrollRec { contentW: 200., contentH: 200., ..Default::default() }).unwrap();
        tx.anchor(2, AnchorRec { anchor: 4, gap: 5., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 2), [10., 45.]);
        scroll(&mut tx, 3, 4., 15.);
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 2), [6., 30.]);
        // Removing an anchor immediately returns the overlay to normal flow.
        tx.remove(4, RemoveRec::default()).unwrap();
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 2), [0., 0.]);
    }
    #[test]
    fn ui_anchor_hit_follows_presented_target_translation() {
        use crate::ui::{extras::Anchor, hit_test::UiHitTree, producer::Producer, tree::Ui};
        let (mut transport, mut compositor) = scene();
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let target = ui.create_element(1);
        let overlay = ui.create_element(1);
        for (node, width) in [(target, 40.0), (overlay, 60.0)] {
            ui.set_style_value(node, 0, 1, width);
            ui.set_style_value(node, 1, 1, 20.0);
            ui.insert(root, node, 0);
        }
        ui.set_anchor(overlay, Anchor { handle: target as u64, placement: 2, gap: 6.0, padding: 0.0, ..Anchor::default() }).unwrap();
        ui.layout(root, 200.0, 200.0);
        let mut producer = Producer::new(root);
        transport.commit(&mut producer.generate(&mut ui).tx).unwrap();
        compositor.frame(0.0);
        let mut tx = Transaction::new();
        tx.animate(crate::ui::scene::group_id(target as u32), AnimateRec { prop: Prop::Y, target: 16.0, ..Default::default() }).unwrap();
        transport.commit(&mut tx).unwrap();
        compositor.frame(0.0);
        let hit = UiHitTree { ui: &ui, transport: Some(&transport), root };
        assert_eq!(hit.absolute_position(ui.index(overlay), 0), [46.0, 16.0]);
        assert_eq!(hit.pick(50.0, 25.0), overlay);
        assert_ne!(hit.pick(50.0, 5.0), overlay);
    }
    #[test]
    fn sticky_tracks_both_axes_and_stops_at_section_end() {
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 200., 200.]); tx.set_root(1).unwrap();
        node(&mut tx, 2, 1, [10., 20., 100., 100.]);
        node(&mut tx, 3, 2, [0., 0., 150., 150.]);
        node(&mut tx, 4, 3, [20., 30., 20., 10.]);
        tx.scrollable(2, ScrollRec { contentW: 400., contentH: 400., ..Default::default() }).unwrap();
        tx.sticky(4, StickyRec { scroll: 2, top: 5., left: 6., right: f32::NAN, bottom: f32::NAN, maxX: 150., maxY: 150., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 4), [30., 50.]);
        scroll(&mut tx, 2, 40., 60.);
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 4), [16., 25.]);
        scroll(&mut tx, 2, 140., 140.);
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 4), [0., 20.]);
        tx.sticky(4, StickyRec::default()).unwrap();
        scroll(&mut tx, 2, 0., 0.);
        t.commit(&mut tx).unwrap(); c.frame(0.);
        assert_eq!(position(&t, 4), [30., 50.]);
    }

    mod caret;

    /// Only an endless animation is on screen: nothing changes the scene, and every frame of the window still has to be drawn.
    #[test]
    fn an_endless_animation_keeps_the_window_drawing_until_it_ends() {
        use crate::backend::FrameOutcome::{Idle, Submitted};
        let (mut t, mut c) = scene();
        let mut tx = Transaction::new();
        node(&mut tx, 1, 0, [0., 0., 200., 200.]);
        node(&mut tx, 2, 1, [0., 0., 100., 100.]);
        node(&mut tx, 3, 1, [100., 0., 50., 50.]);
        tx.set_root(1).unwrap();
        tx.set_paint(2, PaintRec { background: 0xff, ..Default::default() }).unwrap();
        let half = [LoopKey { offset: 0., value: 1., x2: 1., y2: 1., ..Default::default() },
            LoopKey { offset: 0.5, value: 0.5, x2: 1., y2: 1., ..Default::default() }, LoopKey { offset: 1., value: 1., x2: 1., y2: 1., ..Default::default() }];
        tx.loop_track(2, LoopRec { prop: Prop::Opacity, period: 2000., ..Default::default() }, &half).unwrap();
        t.commit(&mut tx).unwrap();
        let mut seen = vec![];
        for _ in 0..5 {
            assert_eq!(c.frame_with(if seen.is_empty() { 0. } else { 250. }, true, |_| true), Submitted, "after {} ms", c.now);
            seen.push(t.presented(2).unwrap().opacity);
        }
        assert_eq!(seen, [1., 0.875, 0.75, 0.625, 0.5]);
        // Nobody sees the window: nothing is drawn, and it goes on where the time is once somebody does.
        c.hidden = true;
        for _ in 0..2 { assert_eq!(c.frame_with(250., true, |_| panic!("presented")), crate::backend::FrameOutcome::Dropped); }
        assert!(!c.in_motion(), "no frames are needed for it");
        c.pass(500., 0.);
        c.hidden = false;
        while t.poll().is_some() {}
        assert_eq!(c.frame_with(250., true, |_| true), Submitted);
        assert!(t.poll().is_none(), "the time that is made up for tells nobody anything");
        assert_eq!(t.presented(2).unwrap().opacity, 0.875);
        // What comes to an end needs its frames also then.
        c.hidden = true;
        tx.keyframes(3, KeyframesRec { prop: Prop::Opacity, period: 100., iterations: 1., ..Default::default() }, &half).unwrap();
        t.commit(&mut tx).unwrap();
        for moving in [true, true, false, false] {
            assert_eq!(c.frame_with(60., true, |_| panic!("presented")), crate::backend::FrameOutcome::Dropped);
            assert_eq!(c.in_motion(), moving);
        }
        c.hidden = false;
        // The same with keyframes that repeat for ever, also while they wait for their delay.
        tx.loop_track(2, LoopRec { prop: Prop::Opacity, ..Default::default() }, &[]).unwrap();
        tx.keyframes(2, KeyframesRec { prop: Prop::Opacity, period: 2000., delay: 100., ..Default::default() }, &half).unwrap();
        t.commit(&mut tx).unwrap();
        for dt in [0., 50., 50., 1000.] { assert_eq!(c.frame_with(dt, true, |_| true), Submitted); }
        assert_eq!(t.presented(2).unwrap().opacity, 0.5);
        // Without it the window rests again.
        tx.remove(2, RemoveRec::default()).unwrap();
        t.commit(&mut tx).unwrap();
        assert_eq!(c.frame_with(16., true, |_| true), Submitted);
        for _ in 0..3 { assert_eq!(c.frame_with(16., true, |_| true), Idle); }
        node(&mut tx, 4, 1, [0., 0., 10., 10.]);
        tx.loop_track(4, LoopRec { prop: Prop::Rotate, period: 1000., ..Default::default() }, &half).unwrap();
        t.commit(&mut tx).unwrap();
        for _ in 0..3 { assert_eq!(c.frame_with(16., true, |_| true), Submitted); }
        tx.loop_track(4, LoopRec { prop: Prop::Count, ..Default::default() }, &[]).unwrap();
        t.commit(&mut tx).unwrap();
        assert_eq!(c.frame_with(16., true, |_| true), Submitted);
        for _ in 0..3 { assert_eq!(c.frame_with(16., true, |_| true), Idle); }
    }

    /// Two icons whose numbers are 4096 apart are two masks at every size, whichever is drawn first.
    #[test]
    fn icons_of_any_number_have_their_own_mask() {
        let icons = crate::icons::Icons::default().register(&format!("p0000oooot{}p0000oo00t", "t".repeat(4095))).unwrap();
        let drawn = |numbers: &[u32]| {
            let (mut t, mut c) = scene();
            let mut tx = Transaction::new();
            node(&mut tx, 1, 0, [0., 0., 200., 200.]);
            tx.set_root(1).unwrap();
            tx.upload_icons(icons.clone()).unwrap();
            for (id, &icon) in (2..).zip(numbers) {
                node(&mut tx, id, 1, [icon as f32 / 100., 0., 40., 40.]);
                tx.glyphs(id, GlyphsRec { color: 0xff, size: 16.25, font: 2, ..Default::default() }, &[Glyph { glyph: icon, x: 0., y: 0. }]).unwrap();
            }
            t.commit(&mut tx).unwrap();
            c.frame(0.);
            c.backend.read_back().to_vec()
        };
        let both: Vec<u32> = drawn(&[0]).iter().zip(drawn(&[4096])).map(|(a, b)| a | b).collect();
        assert!(drawn(&[0]) != drawn(&[4096]));
        assert!(drawn(&[0, 4096]) == both);
        assert!(drawn(&[4096, 0]) == both);
    }
}
