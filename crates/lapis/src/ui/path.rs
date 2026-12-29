//! UI worker side of `<Path>` / `<Svg>`: geometry and attributes of each path node,
//! the path table (path ids deduplicated by content hash, with reference counts), the gradient table (likewise), the "user units → group local coordinates" matrix from viewBox and `transform`,
//! paint and inheritable property resolution by SVG rules (style > class > attribute > inherited > default), UploadPath / UploadGradient / SetPath /
//! SetClip / releases sent after scene generation (only on change), and hit testing.
//!
//! Nodes: `<Path>` (K_PATH, a layout leaf), `<Svg>` (K_SVG, laid out like `<Path>`, children are shapes), shapes (K_SHAPE: `Path` / `Circle` / … and `G`).
//! Shape nodes take no part in flex: after layout [`Ui::place_shapes`] computes their boxes from geometry and viewBox (painted bounds plus half the line width and hitSlop); a `G` box is
//! the union of its child shapes. Each shape is a compositor group, so events, hit testing, animation and Presence work as usual.
//!
//! Attributes come from TS (the adapter's `setPathData(d)`, `setPathAttrs(nums)` and `setClipPath(d, evenodd)`; layout of nums in [`Attrs::from_nums`]).
//! TS turns shape geometry (cx / r, x / y / width / height / rx / ry, points etc.) into `d` (shapeD in packages/lapis/src/graphics/path-attrs.ts).
#![forbid(unsafe_code)]

use crate::path_node::PathGeometry;
use lapis_path::PathData;
use std::collections::HashMap;
use std::sync::Arc;

use crate::wire::{ClipRec, GradientRec, Motion, MotionKind, PaintAnim, PathFlag, SetPathRec, Trace};

/// Paint (attribute or style field)
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub enum Paint {
    /// Not set: inherited or default
    #[default]
    Unset,
    None,
    Current,
    Color(u32),
    /// Gradient (content hash of the spec; spec and gradient id are in the gradient table of [`PathTable`])
    Gradient(u64),
}

/// Value of the fill / stroke style fields: 0 = none (transparent), 1 = currentColor, else 0xRRGGBBAA (black with alpha 1/255 is given up for currentColor)
pub const PAINT_NONE: u32 = 0;
pub const PAINT_CURRENT: u32 = 1;

impl Paint {
    pub fn from_field(v: u32) -> Paint {
        match v {
            PAINT_NONE => Paint::None,
            PAINT_CURRENT => Paint::Current,
            c => Paint::Color(c),
        }
    }
    fn from_nums(kind: f64, color: f64, grad: Option<u64>) -> Paint {
        match kind as i32 {
            1 => Paint::None,
            2 => Paint::Current,
            3 => Paint::Color(color as i64 as u32),
            4 => grad.map_or(Paint::None, Paint::Gradient),
            _ => Paint::Unset,
        }
    }
}

/// Gradient spec (the numbers of GradientRec): [kind, units, spread, p0..p5, count, (offset, color) × count]
#[derive(Clone, Debug, PartialEq)]
pub struct GradSpec(Arc<[u32]>);

impl GradSpec {
    const HEAD: usize = 10;
    /// The spec in nums (None when incomplete or of unknown kind)
    fn parse(n: &[f64]) -> Option<GradSpec> {
        if n.len() < Self::HEAD || !(n[0] == 1.0 || n[0] == 2.0) {
            return None;
        }
        let stops = &n[Self::HEAD..];
        if stops.len() > 2 * lapis_path::paint::MAX_STOPS || !stops.len().is_multiple_of(2)
            || n[9] != (stops.len() / 2) as f64
            || !matches!(n[1], 0.0 | 1.0) || !matches!(n[2], 0.0 | 1.0 | 2.0)
            || n[3..9].iter().any(|&v| !(v as f32).is_finite())
            || stops.as_chunks::<2>().0.iter().any(|s| !(s[0] as f32).is_finite() || s[1] != s[1] as u32 as f64)
        {
            return None;
        }
        // Store and intern the exact words sent to the compositor. Colors are u32,
        // including the alpha byte that would be lost by rounding through f32.
        let mut words = Vec::with_capacity(n.len());
        words.extend(n[..3].iter().map(|&v| v as u32));
        words.extend(n[3..9].iter().map(|&v| (v as f32).to_bits()));
        words.push(n[9] as u32);
        for pair in stops.as_chunks::<2>().0 {
            words.extend([(pair[0] as f32).to_bits(), pair[1] as u32]);
        }
        Some(GradSpec(words.into()))
    }
    fn hash(&self) -> u64 {
        // std's SipHash (DefaultHasher::new() has fixed keys, stable within a process); the content key is used only in process, never persisted or sent.
        use std::hash::{Hash, Hasher};
        let mut s = std::collections::hash_map::DefaultHasher::new();
        self.0.hash(&mut s);
        let h = s.finish();
        h.max(1)
    }
    fn record(&self) -> (GradientRec, &[u32]) {
        let n = &self.0;
        let r = GradientRec {
            kind: n[0],
            units: n[1],
            spread: n[2],
            count: n[9],
            p0: f32::from_bits(n[3]),
            p1: f32::from_bits(n[4]),
            p2: f32::from_bits(n[5]),
            p3: f32::from_bits(n[6]),
            p4: f32::from_bits(n[7]),
            p5: f32::from_bits(n[8]),
            ..Default::default()
        };
        (r, &n[Self::HEAD..])
    }
}

/// Attributes of a node (element attributes, like SVG presentation attributes). The `Option` ones are inheritable (absent = inherit).
#[derive(Clone, Debug, PartialEq)]
pub struct Attrs {
    pub view_box: Option<[f32; 4]>,
    /// preserveAspectRatio: 0 none, 1..9 = x(Min|Mid|Max) × y(Min|Mid|Max) (row major: 1 xMinYMin … 5 xMidYMid … 9 xMaxYMax)
    pub align: u32,
    pub slice: bool,
    pub fill: Paint,
    pub stroke: Paint,
    pub stroke_width: Option<f32>,
    pub fill_opacity: f32,
    pub stroke_opacity: f32,
    pub cap: Option<u32>,
    pub join: Option<u32>,
    pub miter: f32,
    pub evenodd: Option<bool>,
    pub start: f32,
    pub end: f32,
    pub dash_offset: f32,
    pub non_scaling: bool,
    /// 0 painted, 1 fill, 2 stroke, 3 bounds, 4 none
    pub hit: u32,
    pub hit_slop: f32,
    /// Channels bound to a MotionValue (driven by the compositor): bit 0 strokeStart, 1 strokeEnd, 2 strokeDashoffset
    pub bound: u32,
    /// `transform` of a shape / `G` ([a, b, c, d, e, f] in the parent's user units; None when absent)
    pub transform: Option<[f32; 6]>,
    pub dash: Vec<f32>,
    /// Specs when fill / stroke is a gradient (registered in the gradient table by [`PathTable::set_attrs`])
    pub grads: [Option<GradSpec>; 2],
}

impl Default for Attrs {
    fn default() -> Self {
        Attrs {
            view_box: None,
            align: 5,
            slice: false,
            fill: Paint::Unset,
            stroke: Paint::Unset,
            stroke_width: None,
            fill_opacity: 1.0,
            stroke_opacity: 1.0,
            cap: None,
            join: None,
            miter: 4.0,
            evenodd: None,
            start: 0.0,
            end: 1.0,
            dash_offset: 0.0,
            non_scaling: false,
            hit: 0,
            hit_slop: 0.0,
            bound: 0,
            transform: None,
            dash: Vec::new(),
            grads: [None, None],
        }
    }
}

/// Length of the fixed part of nums (followed by dashes, the fill gradient spec and the stroke gradient spec)
pub const ATTR_FIXED: usize = 33;

impl Attrs {
    /// Encoding by TS (encodePathAttrs in packages/lapis/src/host/native/path-native.ts; NaN = not set):
    /// 0–3 viewBox, 4 align, 5 slice, 6 fill kind (0 not set, 1 none, 2 currentColor, 3 color, 4 gradient), 7 fill color, 8 / 9 the same for stroke,
    /// 10 strokeWidth, 11 fillOpacity, 12 strokeOpacity, 13 cap, 14 join, 15 miterLimit, 16 fillRule (0 nonzero, 1 evenodd),
    /// 17 strokeStart, 18 strokeEnd, 19 strokeDashoffset, 20 non-scaling-stroke, 21 hitTest, 22 hitSlop, 23 bound channel bits,
    /// 24–29 transform, 30 dash count d, 31 length g1 of the fill gradient spec, 32 length g2 of the stroke one; then d dashes, g1 numbers, g2 numbers
    pub fn from_nums(n: &[f64]) -> Attrs {
        let g = |k: usize, d: f64| n.get(k).copied().filter(|v| !v.is_nan()).unwrap_or(d);
        let opt = |k: usize| n.get(k).copied().filter(|v| v.is_finite());
        let vb = [0, 1, 2, 3].map(|k| g(k, f64::NAN) as f32);
        let fin = |v: f64, d: f32| {
            let v = v as f32;
            if v.is_finite() { v } else { d }
        };
        // Consume each declared segment only if it fits. A bad length
        // leaves no reliable starting position for subsequent segments.
        let mut tail = n.get(ATTR_FIXED..).unwrap_or_default();
        let mut take = |k: usize| {
            let len = n.get(k).copied().unwrap_or(0.0);
            if len.fract() != 0.0 || len < 0.0 || len > tail.len() as f64 {
                tail = &[];
                return &[] as &[f64];
            }
            let (part, rest) = tail.split_at(len as usize);
            tail = rest;
            part
        };
        let mut dash: Vec<f32> = take(30).iter().map(|&v| v as f32).filter(|v| v.is_finite()).collect();
        // SVG: no dashing with a negative value or a zero sum; an odd count is repeated once.
        if dash.iter().any(|v| *v < 0.0) || dash.iter().sum::<f32>() <= 0.0 {
            dash.clear();
        } else if dash.len() % 2 == 1 {
            dash.extend_from_within(..);
        }
        let grads = [GradSpec::parse(take(31)), GradSpec::parse(take(32))];
        let t = [24, 25, 26, 27, 28, 29].map(|k| n.get(k).copied().unwrap_or(f64::NAN) as f32);
        Attrs {
            view_box: if vb.iter().all(|v| v.is_finite()) && vb[2] > 0.0 && vb[3] > 0.0 { Some(vb) } else { None },
            align: (g(4, 5.0) as u32).min(9),
            slice: g(5, 0.0) != 0.0,
            fill: Paint::from_nums(g(6, 0.0), g(7, 0.0), grads[0].as_ref().map(GradSpec::hash)),
            stroke: Paint::from_nums(g(8, 0.0), g(9, 0.0), grads[1].as_ref().map(GradSpec::hash)),
            stroke_width: n.get(10).map(|&v| v as f32).filter(|v| v.is_finite() && *v >= 0.0),
            fill_opacity: fin(g(11, 1.0), 1.0).clamp(0.0, 1.0),
            stroke_opacity: fin(g(12, 1.0), 1.0).clamp(0.0, 1.0),
            cap: opt(13).map(|v| (v as u32).min(2)),
            join: opt(14).map(|v| (v as u32).min(2)),
            miter: fin(g(15, 4.0), 4.0).max(1.0),
            evenodd: opt(16).map(|v| v != 0.0),
            start: fin(g(17, 0.0), 0.0),
            end: fin(g(18, 1.0), 1.0),
            dash_offset: fin(g(19, 0.0), 0.0),
            non_scaling: g(20, 0.0) != 0.0,
            hit: (g(21, 0.0) as u32).min(4),
            hit_slop: fin(g(22, 0.0), 0.0).max(0.0),
            bound: g(23, 0.0) as u32 & 7,
            transform: if t.iter().all(|v| v.is_finite()) { Some(t) } else { None },
            dash,
            grads,
        }
    }
}

/// 2×3 matrices [a, b, c, d, e, f]: `n` first, then `m` (m ∘ n)
pub fn mul(m: [f32; 6], n: [f32; 6]) -> [f32; 6] {
    let t = lapis_path::Affine::new(n).then(&lapis_path::Affine::new(m));
    [t.a, t.b, t.c, t.d, t.tx, t.ty]
}

pub const IDENTITY: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// One path node (`<Path>`, `<Svg>`, shape or `G`)
#[derive(Default)]
pub struct PathNode {
    pub data: Option<Arc<PathData>>,
    pub hash: u64,
    pub attrs: Attrs,
    /// Shape: matrix from user units to the `<Svg>` local coordinates (points), and the box [x, y, w, h] in the `<Svg>` (computed by [`Ui::place_shapes`])
    pub full: Option<[f32; 6]>,
    pub abs: [f32; 4],
}

impl PathNode {
    /// Natural size when none is given: the viewBox width and height, else the bottom right of the path bounds (from the origin)
    pub fn natural(&self) -> [f32; 2] {
        if let Some(vb) = self.attrs.view_box {
            return [vb[2], vb[3]];
        }
        match self.data.as_ref() {
            Some(d) => {
                let b = d.bounds();
                [b[2].max(0.0), b[3].max(0.0)]
            }
            None => [0.0, 0.0],
        }
    }

    /// Matrix [a, b, c, d, e, f] from user units to group local coordinates (points): placed in the content box (x, y, w, h) (relative to the group's top left) by viewBox and
    /// preserveAspectRatio; without viewBox user units are points with the origin at the content box top left
    pub fn matrix(&self, x: f32, y: f32, w: f32, h: f32) -> [f32; 6] {
        let Some([vx, vy, vw, vh]) = self.attrs.view_box else { return [1.0, 0.0, 0.0, 1.0, x, y] };
        let (mut sx, mut sy) = (w / vw, h / vh);
        let a = self.attrs.align;
        if a != 0 {
            let s = if self.attrs.slice { sx.max(sy) } else { sx.min(sy) };
            sx = s;
            sy = s;
        }
        let (ax, ay) = if a == 0 { (0, 0) } else { ((a - 1) % 3, (a - 1) / 3) };
        let tx = x - vx * sx + (w - vw * sx) * ax as f32 / 2.0;
        let ty = y - vy * sy + (h - vh * sy) * ay as f32 / 2.0;
        [sx, 0.0, 0.0, sy, tx, ty]
    }
}

/// Paint resolved from style and inheritance (0xRRGGBBAA with opacity multiplied into alpha; for gradients, gradient id << 8 | opacity; None = not drawn), line width and inheritable geometry properties
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Resolved {
    pub fill: Option<u32>,
    pub stroke: Option<u32>,
    pub width: f32,
    /// fill / stroke is a gradient
    pub fill_grad: bool,
    pub stroke_grad: bool,
    pub cap: u32,
    pub join: u32,
    pub evenodd: bool,
}

/// Color times opacity (alpha rounded)
fn with_opacity(c: u32, o: f32) -> u32 {
    if o >= 1.0 {
        return c;
    }
    let a = ((c & 255) as f32 * o.clamp(0.0, 1.0) + 0.5).floor() as u32;
    (c & !255) | a.min(255)
}

/// SetPath / SetClip already sent (resent only on change)
#[derive(Clone, PartialEq)]
struct Sent {
    bytes: Vec<u32>,
    dash: Vec<u32>,
}

/// Clip path of a node (clipPath: any node may have one)
struct Clip {
    data: Arc<PathData>,
    hash: u64,
    evenodd: bool,
}

/// Path node table, path ids and gradient ids (by node index; [`PathTable::forget`] when a node is freed)
#[derive(Default)]
pub struct PathTable {
    nodes: HashMap<u32, PathNode>,
    /// Content hash → (path id, reference count)
    ids: HashMap<u64, (u32, u32)>,
    next_id: u32,
    /// Pending uploads (path id, data) and releases (path id)
    uploads: Vec<(u32, Arc<PathData>)>,
    releases: Vec<u32>,
    /// Gradient spec hash → (gradient id, reference count, spec); pending uploads and releases
    grads: HashMap<u64, (u32, u32, GradSpec)>,
    next_grad: u32,
    grad_uploads: Vec<(u32, GradSpec)>,
    grad_releases: Vec<u32>,
    /// Node → clip path
    clips: HashMap<u32, Clip>,
    /// Group → SetPath / SetClip sent
    sent: HashMap<u32, Sent>,
    sent_clip: HashMap<u32, Vec<u32>>,
    /// Groups of freed nodes (records cleared at the next send)
    gone: Vec<u32>,
}

pub(crate) struct PathDelta {
    paths: Vec<(u32, Sent)>,
    clips: Vec<(u32, Vec<u32>)>,
    dropped: Vec<u32>,
    counts: [usize; 5],
}

impl PathTable {
    pub fn node(&self, i: u32) -> Option<&PathNode> {
        self.nodes.get(&i)
    }
    pub fn node_mut(&mut self, i: u32) -> Option<&mut PathNode> {
        self.nodes.get_mut(&i)
    }
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty() && self.clips.is_empty()
    }
    pub fn indices(&self) -> Vec<u32> {
        let mut v: Vec<u32> = self.nodes.keys().copied().collect();
        v.sort_unstable();
        v
    }
    /// Nodes with a clip path (sorted)
    pub fn clip_indices(&self) -> Vec<u32> {
        let mut v: Vec<u32> = self.clips.keys().copied().collect();
        v.sort_unstable();
        v
    }

    /// `d` (SVG path syntax). On a parse error the part before it is drawn (as SVG) and the byte position of the error is returned.
    pub fn set_data(&mut self, i: u32, d: &str) -> Option<usize> {
        let (data, err) = PathData::parse(d);
        let hash = data.content_hash();
        let n = self.nodes.entry(i).or_default();
        if n.data.is_some() && n.hash == hash {
            return err.map(|e| e.offset);
        }
        let old = n.data.take().map(|_| n.hash);
        if data.verbs.is_empty() {
            n.hash = 0;
        } else {
            n.hash = hash;
            n.data = Some(Arc::new(data));
        }
        if let Some(h) = old {
            self.unref(h);
        }
        let n = self.nodes.get(&i).unwrap();
        if let Some(d) = n.data.clone() {
            let h = n.hash;
            self.add_ref(h, d);
        }
        err.map(|e| e.offset)
    }

    pub fn set_attrs(&mut self, i: u32, nums: &[f64]) {
        let a = Attrs::from_nums(nums);
        for g in a.grads.iter().flatten() {
            self.grad_ref(g);
        }
        let n = self.nodes.entry(i).or_default();
        let old = std::mem::replace(&mut n.attrs, a);
        for g in old.grads.iter().flatten() {
            self.grad_unref(g.hash());
        }
    }

    /// clipPath: `d` (empty = remove); returns the byte position of a parse error
    pub fn set_clip(&mut self, i: u32, d: &str, evenodd: bool) -> Option<usize> {
        let (data, err) = PathData::parse(d);
        let hash = data.content_hash();
        if let Some(c) = self.clips.get_mut(&i) {
            if c.hash == hash && !data.verbs.is_empty() {
                c.evenodd = evenodd;
                return err.map(|e| e.offset);
            }
        }
        if let Some(c) = self.clips.remove(&i) {
            self.unref(c.hash);
        }
        if !data.verbs.is_empty() {
            let data = Arc::new(data);
            self.add_ref(hash, data.clone());
            self.clips.insert(i, Clip { data, hash, evenodd });
        }
        err.map(|e| e.offset)
    }

    fn add_ref(&mut self, hash: u64, d: Arc<PathData>) {
        if let Some(e) = self.ids.get_mut(&hash) {
            e.1 += 1;
            return;
        }
        self.next_id = self.next_id.wrapping_add(1).max(1);
        while self.ids.values().any(|e| e.0 == self.next_id) {
            self.next_id = self.next_id.wrapping_add(1).max(1);
        }
        self.ids.insert(hash, (self.next_id, 1));
        self.uploads.push((self.next_id, d));
    }

    fn unref(&mut self, hash: u64) {
        let Some(e) = self.ids.get_mut(&hash) else { return };
        e.1 -= 1;
        if e.1 == 0 {
            let id = e.0;
            self.ids.remove(&hash);
            // An upload not sent yet is simply dropped.
            if let Some(k) = self.uploads.iter().position(|u| u.0 == id) {
                self.uploads.remove(k);
            } else {
                self.releases.push(id);
            }
        }
    }

    fn grad_ref(&mut self, g: &GradSpec) {
        let h = g.hash();
        if let Some(e) = self.grads.get_mut(&h) {
            e.1 += 1;
            return;
        }
        // Gradient ids are 24 bits (in fill / stroke of SetPath they are gradient id << 8 | opacity).
        self.next_grad = (self.next_grad + 1) & 0xff_ffff;
        while self.next_grad == 0 || self.grads.values().any(|e| e.0 == self.next_grad) {
            self.next_grad = (self.next_grad + 1) & 0xff_ffff;
        }
        self.grads.insert(h, (self.next_grad, 1, g.clone()));
        self.grad_uploads.push((self.next_grad, g.clone()));
    }

    fn grad_unref(&mut self, h: u64) {
        let Some(e) = self.grads.get_mut(&h) else { return };
        e.1 -= 1;
        if e.1 == 0 {
            let id = e.0;
            self.grads.remove(&h);
            if let Some(k) = self.grad_uploads.iter().position(|u| u.0 == id) {
                self.grad_uploads.remove(k);
            } else {
                self.grad_releases.push(id);
            }
        }
    }

    /// Gradient spec hash → gradient id
    pub fn grad_id(&self, h: u64) -> Option<u32> {
        self.grads.get(&h).map(|e| e.0)
    }

    fn path_id(&self, n: &PathNode) -> u32 {
        if n.data.is_none() {
            return 0;
        }
        self.ids.get(&n.hash).map_or(0, |e| e.0)
    }

    /// Node freed (free_subtree in tree.rs): path node and clip path
    pub fn forget(&mut self, i: u32, group: u32) {
        let mut any = false;
        if let Some(n) = self.nodes.remove(&i) {
            if n.data.is_some() {
                self.unref(n.hash);
            }
            for g in n.attrs.grads.iter().flatten() {
                self.grad_unref(g.hash());
            }
            any = true;
        }
        if let Some(c) = self.clips.remove(&i) {
            self.unref(c.hash);
            any = true;
        }
        if any {
            self.gone.push(group);
        }
    }

    /// After scene generation: upload new paths and gradients, send SetPath for changed path nodes and SetClip for changed clips, release unused path and gradient ids.
    /// `nodes` are (group id, node index, SetPath input); `clips` are (group id, node index, clip path matrix)
    pub(crate) fn prepare(&self, tx: &mut crate::transport::Transaction, nodes: &[(u32, u32, Input)], clips: &[(u32, u32, [f32; 6])]) -> crate::transport::Result<PathDelta> {
        let gone: std::collections::HashSet<_> = self.gone.iter().copied().collect();
        let mut paths = Vec::new();
        let mut changed_clips = Vec::new();
        for (id, d) in &self.uploads {
            tx.upload_path_data(*id, d.clone())?;
        }
        for (id, g) in &self.grad_uploads {
            let (r, stops) = g.record();
            tx.upload_gradient(*id, r, stops)?;
        }
        for (gid, i, input) in nodes {
            let Some(n) = self.nodes.get(i) else { continue };
            let rec = SetPathRec { id: *gid, path: self.path_id(n), ..n.record(input) };
            // A node without geometry (`G`, `<Svg>`) that was never sent is not sent.
            if rec.path == 0 && !self.sent.contains_key(gid) {
                continue;
            }
            let dash = &n.attrs.dash;
            let mut bytes = Vec::with_capacity(std::mem::size_of::<SetPathRec>() / 4);
            rec.trace(&mut bytes);
            let sent = Sent { bytes, dash: dash.iter().map(|v| v.to_bits()).collect() };
            if !gone.contains(gid) && self.sent.get(gid) == Some(&sent) {
                continue;
            }
            tx.set_path(*gid, rec, dash)?;
            paths.push((*gid, sent));
        }
        // Clips: send those present (on change) and path 0 for those gone.
        let live: std::collections::HashSet<u32> = clips.iter().map(|c| c.0).collect();
        let mut dropped: Vec<u32> = self.sent_clip.keys().copied().filter(|g| !live.contains(g) && !gone.contains(g)).collect();
        dropped.sort_unstable();
        for &g in &dropped {
            tx.set_clip(g, ClipRec { path: 0, ..Default::default() })?;
        }
        for (gid, i, m) in clips {
            let Some(c) = self.clips.get(i) else { continue };
            let path = self.ids.get(&c.hash).map_or(0, |e| e.0);
            let r = ClipRec {
                path,
                flags: if c.evenodd { PathFlag::EvenOdd } else { 0 },
                m0: m[0],
                m1: m[1],
                m2: m[2],
                m3: m[3],
                m4: m[4],
                m5: m[5],
                ..Default::default()
            };
            let words = vec![r.path, r.flags, r.m0.to_bits(), r.m1.to_bits(), r.m2.to_bits(), r.m3.to_bits(), r.m4.to_bits(), r.m5.to_bits()];
            if !gone.contains(gid) && self.sent_clip.get(gid) == Some(&words) {
                continue;
            }
            tx.set_clip(*gid, r)?;
            changed_clips.push((*gid, words));
        }
        for &id in &self.releases {
            tx.release_path(id)?;
        }
        for &id in &self.grad_releases {
            tx.release_gradient(id)?;
        }
        Ok(PathDelta {
            paths, clips: changed_clips, dropped,
            counts: [self.gone.len(), self.uploads.len(), self.grad_uploads.len(),
                     self.releases.len(), self.grad_releases.len()],
        })
    }

    pub(crate) fn acknowledge(&mut self, delta: PathDelta) {
        let [gone, uploads, grads, releases, grad_releases] = delta.counts;
        for g in self.gone.drain(..gone) {
            self.sent.remove(&g);
            self.sent_clip.remove(&g);
        }
        self.uploads.drain(..uploads);
        self.grad_uploads.drain(..grads);
        self.releases.drain(..releases);
        self.grad_releases.drain(..grad_releases);
        for g in delta.dropped { self.sent_clip.remove(&g); }
        self.sent.extend(delta.paths);
        self.sent_clip.extend(delta.clips);
    }
}

impl PathNode {
    fn record(&self, input: &Input) -> SetPathRec {
        let a = &self.attrs;
        let r = &input.paint;
        let mut flags = 0;
        if r.evenodd {
            flags |= PathFlag::EvenOdd;
        }
        if a.non_scaling {
            flags |= PathFlag::NonScalingStroke;
        }
        if r.fill.is_some() {
            flags |= PathFlag::HasFill;
            if r.fill_grad {
                flags |= PathFlag::FillGradient;
            }
        }
        if r.stroke.is_some() && r.width > 0.0 {
            flags |= PathFlag::HasStroke;
            if r.stroke_grad {
                flags |= PathFlag::StrokeGradient;
            }
        }
        for (bit, keep) in [PathFlag::KeepStart, PathFlag::KeepEnd, PathFlag::KeepDash].into_iter().enumerate() {
            if a.bound & (1 << bit) != 0 {
                flags |= keep;
            }
        }
        let m = input.matrix;
        let motion = input.motion.unwrap_or(Motion { kind: MotionKind::None, ..Default::default() });
        SetPathRec {
            flags,
            fill: r.fill.unwrap_or(0),
            stroke: r.stroke.unwrap_or(0),
            strokeWidth: r.width,
            miterLimit: a.miter,
            capJoin: r.cap | (r.join << 4),
            start: a.start,
            end: a.end,
            dashOffset: a.dash_offset,
            m0: m[0],
            m1: m[1],
            m2: m[2],
            m3: m[3],
            m4: m[4],
            m5: m[5],
            anim: if input.motion.is_some() { PaintAnim::Colors } else { 0 },
            motion,
            hitTest: a.hit,
            hitSlop: a.hit_slop,
            ..Default::default()
        }
    }
}

/// Input of SetPath (computed by Ui: content box, style and inheritance)
#[derive(Clone, Copy, Debug)]
pub struct Input {
    pub matrix: [f32; 6],
    pub paint: Resolved,
    /// Transition of transition-colors (immediate when absent)
    pub motion: Option<Motion>,
}

/// One layer of inheritable properties: a node's style fields and element attributes combined (style over attribute); unset ones are Unset / None
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Layer {
    pub fill: Paint,
    pub stroke: Paint,
    pub width: Option<f32>,
    pub cap: Option<u32>,
    pub join: Option<u32>,
    pub evenodd: Option<bool>,
}

impl Layer {
    /// A node's own layer: style fields (class / style) over element attributes
    pub fn of(f: Fields, a: Option<&Attrs>) -> Layer {
        let pick = |style: Option<u32>, attr: Paint| style.map_or(attr, Paint::from_field);
        Layer {
            fill: pick(f.fill, a.map_or(Paint::Unset, |a| a.fill)),
            stroke: pick(f.stroke, a.map_or(Paint::Unset, |a| a.stroke)),
            width: f.width.or(a.and_then(|a| a.stroke_width)),
            cap: a.and_then(|a| a.cap),
            join: a.and_then(|a| a.join),
            evenodd: a.and_then(|a| a.evenodd),
        }
    }
    /// Fill the unset ones from `p` (inheritance: the nearest one set)
    pub fn or(self, p: Layer) -> Layer {
        let paint = |a: Paint, b: Paint| if a == Paint::Unset { b } else { a };
        Layer {
            fill: paint(self.fill, p.fill),
            stroke: paint(self.stroke, p.stroke),
            width: self.width.or(p.width),
            cap: self.cap.or(p.cap),
            join: self.join.or(p.join),
            evenodd: self.evenodd.or(p.evenodd),
        }
    }
    pub fn complete(&self) -> bool {
        self.fill != Paint::Unset && self.stroke != Paint::Unset && self.width.is_some() && self.cap.is_some() && self.join.is_some() && self.evenodd.is_some()
    }
}

/// Paint resolution: the node's own layer (style > element attribute) > ancestors' layers (inherited; within one ancestor also style > attribute) > default (fill black, no stroke,
/// width 1, butt, miter, nonzero). `current` is the effective text color; `grad` maps a gradient spec hash to its gradient id
pub fn resolve(attrs: &Attrs, own: Fields, inherited: Layer, current: u32, grad: &dyn Fn(u64) -> Option<u32>) -> Resolved {
    let eff = Layer::of(own, Some(attrs)).or(inherited);
    let paint = |p: Paint, default: Paint, opacity: f32| -> (Option<u32>, bool) {
        let p = if p == Paint::Unset { default } else { p };
        match p {
            Paint::Color(c) => (Some(with_opacity(c, opacity)).filter(|c| c & 255 != 0), false),
            Paint::Current => (Some(with_opacity(current, opacity)).filter(|c| c & 255 != 0), false),
            Paint::Gradient(h) => {
                let a = ((opacity.clamp(0.0, 1.0) * 255.0) + 0.5).floor() as u32;
                (grad(h).filter(|_| a != 0).map(|id| (id << 8) | a), true)
            }
            _ => (None, false),
        }
    };
    let (fill, fill_grad) = paint(eff.fill, Paint::Color(0x000000ff), attrs.fill_opacity);
    let (stroke, stroke_grad) = paint(eff.stroke, Paint::None, attrs.stroke_opacity);
    Resolved {
        fill,
        stroke,
        width: eff.width.unwrap_or(1.0),
        fill_grad: fill_grad && fill.is_some(),
        stroke_grad: stroke_grad && stroke.is_some(),
        cap: eff.cap.unwrap_or(0),
        join: eff.join.unwrap_or(0),
        evenodd: eff.evenodd.unwrap_or(false),
    }
}

/// The fill / stroke / strokeWidth style fields of one node (those set)
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Fields {
    pub fill: Option<u32>,
    pub stroke: Option<u32>,
    pub width: Option<f32>,
}

// ───────── Path interface of Ui (the node table in tree.rs only adds K_PATH / K_SVG / K_SHAPE and the paths field; the rest is here) ─────────

use super::style::{B_COLOR, T_FILL, T_STROKE, T_STROKEWIDTH};
use super::tree::{Ui, D_PAINT, F_ABSSUB, K_PATH, K_SHAPE, K_SVG};

/// Whether the node is of a path table kind (`<Path>`, `<Svg>`, shape)
fn vector_kind(k: u32) -> bool {
    k == K_PATH || k == K_SVG || k == K_SHAPE
}

impl Ui {
    /// The `d` attribute (SVG path syntax; `None` = remove). Returns the byte position of a parse error (the part before it is drawn, as SVG)
    pub fn set_path_data(&mut self, h: i64, d: Option<&str>) -> Option<usize> {
        let i = self.need(h);
        assert!(vector_kind(self.kind_of(i)), "lapis: setPathData on a node that is not a <Path> / <Svg> shape");
        let pass = self.path_pass(i);
        let err = self.paths.set_data(i, d.unwrap_or(""));
        self.mark_layout(i);
        if pass != self.path_pass(i) { self.touch(i, super::tree::D_BOX); }
        self.touch(i, D_PAINT);
        err
    }

    /// Other attributes (encoding of [`Attrs::from_nums`])
    pub fn set_path_attrs(&mut self, h: i64, nums: &[f64]) {
        let i = self.need(h);
        assert!(vector_kind(self.kind_of(i)), "lapis: setPathAttrs on a node that is not a <Path> / <Svg> shape");
        let before = self.paths.node(i).map(|n| (n.attrs.view_box, n.attrs.align, n.attrs.slice));
        let pass = self.path_pass(i);
        self.paths.set_attrs(i, nums);
        if pass != self.path_pass(i) { self.touch(i, super::tree::D_BOX); }
        let after = self.paths.node(i).map(|n| (n.attrs.view_box, n.attrs.align, n.attrs.slice));
        if before != after {
            self.mark_layout(i);
        }
        // Inherited properties changed: the whole subtree must resend SetPath (emit sends only changed ones).
        self.paint_subtree(i);
    }

    /// clipPath (any node; empty `d` removes): clip path coordinates are the node's user units (shapes and `G`: theirs; other nodes: points relative to the box's top left)
    pub fn set_clip_path(&mut self, h: i64, d: Option<&str>, evenodd: bool) -> Option<usize> {
        let i = self.need(h);
        let err = self.paths.set_clip(i, d.unwrap_or(""), evenodd);
        self.touch(i, D_PAINT);
        err
    }

    fn path_fields(&self, i: u32) -> Fields {
        let s = self.props_at(i);
        Fields {
            fill: (s.mask4 & T_FILL != 0).then_some(s.fill),
            stroke: (s.mask4 & T_STROKE != 0).then_some(s.stroke),
            width: (s.mask4 & T_STROKEWIDTH != 0).then_some(s.stroke_width),
        }
    }

    /// Paint, line width and inheritable geometry properties of node i
    pub fn path_paint(&self, i: u32) -> Resolved {
        let own = self.path_fields(i);
        let mut inherited = Layer::default();
        let mut p = self.link(0, i);
        while p != 0 && !inherited.complete() {
            let attrs = self.paths.node(p).map(|n| &n.attrs).filter(|_| vector_kind(self.kind_of(p)));
            inherited = inherited.or(Layer::of(self.path_fields(p), attrs));
            p = self.link(0, p);
        }
        // currentColor: the nearest node, starting at itself, that set color
        let mut current = 0x000000ff;
        let mut p = i;
        while p != 0 {
            let s = self.props_at(p);
            if s.mask & B_COLOR != 0 {
                current = s.color;
                break;
            }
            p = self.link(0, p);
        }
        let default;
        let attrs = match self.paths.node(i) {
            Some(n) => &n.attrs,
            None => { default = Attrs::default(); &default }
        };
        resolve(attrs, own, inherited, current, &|h| self.paths.grad_id(h))
    }

    /// User units → group local coordinates (points): `<Path>` / `<Svg>` place by viewBox in the content box (box minus padding); shapes use the matrix
    /// computed by [`Ui::place_shapes`] minus their own box's top left
    pub fn path_matrix(&self, i: u32) -> [f32; 6] {
        let Some(n) = self.paths.node(i) else { return IDENTITY };
        if self.kind_of(i) == K_SHAPE {
            let Some(full) = n.full else { return IDENTITY };
            return mul([1.0, 0.0, 0.0, 1.0, -n.abs[0], -n.abs[1]], full);
        }
        let b = self.layout_box(i);
        let [pt, pr, pb, pl] = [0, 1, 2, 3].map(|k| self.pad_at(i, k) as f32);
        let m = n.matrix(pl, pt, (b[2] - pl - pr).max(0.0), (b[3] - pt - pb).max(0.0));
        // The transform of a standalone `<Path>` is in viewBox coordinates (as on the Web: on the `<path>` inside).
        match (self.kind_of(i), n.attrs.transform) {
            (K_PATH, Some(t)) => mul(m, t),
            _ => m,
        }
    }

    /// Place shapes after layout. For each `<Svg>` shape subtree: matrix = viewBox matrix ∘ each level's `transform`; box = painted bounds
    /// (the four corners of the geometry bounds through the matrix, plus half the line width (points) and hitSlop); a `G` box is the union of child shapes; boxes are written relative to the parent node
    pub fn place_shapes(&mut self) {
        if self.paths.nodes.is_empty() || !self.vector_tree_changed() {
            return;
        }
        for i in self.paths.indices() {
            if self.kind_of(i) != K_SVG {
                continue;
            }
            let m = self.path_matrix(i);
            let mut c = self.link(1, i);
            let mut any = false;
            while c != 0 {
                if self.kind_of(c) == K_SHAPE {
                    self.place_shape(c, m);
                    let a = self.paths.node(c).map_or([0.0; 4], |n| n.abs);
                    self.write_box(c, a);
                    any = true;
                }
                c = self.link(3, c);
            }
            self.mark_shape_parent(i, any);
        }
    }

    /// A shape may extend outside its parent's box (stroke, geometry outside the viewBox): mark the parent "has an absolutely positioned subtree" so hit testing descends (same in both layout engines)
    fn mark_shape_parent(&mut self, i: u32, any: bool) {
        if any {
            self.set_flags(i, self.flags_of(i) | F_ABSSUB);
        }
    }

    /// Matrix of shape i and its box in the `<Svg>` (recursive; `parent` is the parent's user units → `<Svg>` local coordinates). Child shape boxes are written relative to i
    fn place_shape(&mut self, i: u32, parent: [f32; 6]) {
        let t = self.paths.node(i).and_then(|n| n.attrs.transform).unwrap_or(IDENTITY);
        let full = mul(parent, t);
        let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        if let Some(d) = self.paths.node(i).and_then(|n| n.data.clone()) {
            let r = self.path_paint(i);
            let a = &self.paths.node(i).unwrap().attrs;
            let [x0, y0, x1, y1] = d.bounds();
            let xf = lapis_path::Affine::new(full);
            for (x, y) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
                let (px, py) = xf.apply(x, y);
                b = [b[0].min(px), b[1].min(py), b[2].max(px), b[3].max(py)];
            }
            // at least as far as the stroke is painted: the wider way of the matrix, miter tips and square caps
            let w = if r.stroke.is_some() { if a.non_scaling { r.width } else { r.width * xf.max_scale() } } else { 0.0 };
            let tip = if r.join == 0 { a.miter } else { 1.0 };
            let e = w / 2.0 * tip.max(if r.cap == 2 { std::f32::consts::SQRT_2 } else { 1.0 }) + a.hit_slop;
            b = [b[0] - e, b[1] - e, b[2] + e, b[3] + e];
        }
        let mut c = self.link(1, i);
        while c != 0 {
            if self.kind_of(c) == K_SHAPE {
                self.place_shape(c, full);
                let a = self.paths.node(c).map_or([0.0; 4], |n| n.abs);
                if a[2] > 0.0 || a[3] > 0.0 {
                    b = [b[0].min(a[0]), b[1].min(a[1]), b[2].max(a[0] + a[2]), b[3].max(a[1] + a[3])];
                }
            }
            c = self.link(3, c);
        }
        let abs = if b[0] <= b[2] && b[1] <= b[3] { [b[0], b[1], b[2] - b[0], b[3] - b[1]] } else { [0.0; 4] };
        if let Some(n) = self.paths.node_mut(i) {
            n.full = Some(full);
            n.abs = abs;
        } else {
            // A shape without any attributes yet (`G`): register an empty node so the matrix has a place.
            self.paths.set_attrs(i, &[]);
            let n = self.paths.node_mut(i).unwrap();
            n.full = Some(full);
            n.abs = abs;
        }
        // Child shapes: positions relative to i
        let mut c = self.link(1, i);
        let mut any = false;
        while c != 0 {
            if self.kind_of(c) == K_SHAPE {
                let a = self.paths.node(c).map_or([0.0; 4], |n| n.abs);
                self.write_box(c, [a[0] - abs[0], a[1] - abs[1], a[2], a[3]]);
                any = true;
            }
            c = self.link(3, c);
        }
        self.mark_shape_parent(i, any);
    }

    // Topology, inherited paint and nested SVG transforms can affect
    // descendants whose own layout boxes are unchanged. Independent paths
    // otherwise use the existing publication-aware dirty list.
    fn vector_tree_changed(&self) -> bool {
        self.dirty().iter().any(|&h| {
            let i = self.index(h);
            i != 0 && (self.flags_of(i) & super::tree::D_STRUCT != 0
                || matches!(self.kind_of(i), K_SHAPE | K_SVG)
                || self.link(1, i) != 0 && self.flags_of(i) & D_PAINT != 0)
        })
    }

    /// Path nodes that need SetPath after scene generation: (group id, node index, input)
    pub fn path_inputs(&self) -> Vec<(u32, u32, Input)> {
        let mut out = Vec::new();
        if self.paths.nodes.is_empty() { return out; }
        let candidates = if self.vector_tree_changed() {
            self.paths.indices()
        } else {
            let mut changed: Vec<_> = self.dirty().iter().map(|&h| self.index(h))
                .filter(|&i| self.paths.nodes.contains_key(&i)).collect();
            changed.sort_unstable();
            changed
        };
        for i in candidates {
            if !vector_kind(self.kind_of(i)) {
                continue;
            }
            let s = self.props_at(i);
            let motion = if s.transition as u32 & super::scene::T_COLOR != 0 { super::scene::style_motion(s) } else { None };
            let input = Input { matrix: self.path_matrix(i), paint: self.path_paint(i), motion };
            out.push((super::scene::group_id(self.handle_of(i) as u32), i, input));
        }
        out
    }

    /// Nodes that need SetClip after scene generation: (group id, node index, clip path user units → group local coordinates)
    pub fn clip_inputs(&self) -> Vec<(u32, u32, [f32; 6])> {
        self.paths
            .clip_indices()
            .into_iter()
            .filter(|&i| self.kind_of(i) != super::tree::K_FREE)
            .map(|i| (super::scene::group_id(self.handle_of(i) as u32), i, self.clip_matrix(i)))
            .collect()
    }

    // A group has no geometry of its own. Publish the same decision in
    // HitThrough even when there is no SetPath (or it has just been cleared).
    pub(super) fn path_pass(&self, i: u32) -> bool {
        match self.kind_of(i) {
            K_SHAPE => self.paths.node(i).is_none_or(|n| n.data.is_none()),
            K_PATH => self.paths.node(i).is_some_and(|n| n.data.is_none() && n.attrs.hit != 3),
            _ => false,
        }
    }

    pub fn path_hit(&self, i: u32, x: f64, y: f64) -> bool {
        if !matches!(self.kind_of(i), K_PATH | K_SHAPE) { return true; }
        let Some(n) = self.paths.node(i) else { return !self.path_pass(i) };
        let Some(data) = &n.data else { return !self.path_pass(i) };
        let input = Input { matrix: self.path_matrix(i), paint: self.path_paint(i), motion: None };
        PathGeometry::new(&n.record(&input)).contains(data, &n.attrs.dash, [x as f32, y as f32])
    }

    fn clip_matrix(&self, i: u32) -> [f32; 6] {
        if self.kind_of(i) == K_SHAPE { self.path_matrix(i) } else { IDENTITY }
    }

    pub fn clip_hit(&self, i: u32, x: f64, y: f64) -> bool {
        let Some(c) = self.paths.clips.get(&i) else { return true };
        PathGeometry::clip(self.clip_matrix(i), c.evenodd).contains(&c.data, &[], [x as f32, y as f32])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_candidates_follow_pending_publication() {
        let mut ui = Ui::default();
        let plain = ui.create_element(1);
        let mut paths = Vec::new();
        for _ in 0..1000 {
            let h = ui.create_element(K_PATH as i32);
            ui.set_path_data(h, Some("M0 0L2 2"));
            paths.push(h);
        }
        let initial = ui.path_inputs().len();
        ui.clear_dirty();
        ui.set_style_value(plain, 0, 1, 20.);
        let unrelated = ui.path_inputs().len();
        ui.set_path_data(paths[80], Some("M0 0L3 2"));
        let single = ui.path_inputs().len();
        eprintln!("path candidates {initial}/{unrelated}/{single}");
        assert_eq!((initial, unrelated, single), (1000, 0, 1));
        ui.track_later_writes();
        ui.set_path_data(paths[80], Some("M0 0L4 2"));
        ui.acknowledge_dirty(0);
        assert_eq!(ui.path_inputs()[0].1, ui.index(paths[80]));
    }

    fn nums(f: &[(usize, f64)], dash: &[f64]) -> Vec<f64> {
        let mut v = vec![f64::NAN; ATTR_FIXED];
        for (k, x) in f {
            v[*k] = *x;
        }
        v[30] = dash.len() as f64;
        v[31] = 0.0;
        v[32] = 0.0;
        v.extend_from_slice(dash);
        v
    }
    fn no_grad(_: u64) -> Option<u32> {
        None
    }

    #[test]
    fn a_shapes_box_covers_the_stroke_as_painted() {
        // (join, cap, horizontal scale) → how far a 4-wide stroke reaches: miter tips (limit 4), square corners, the wider scale
        for (join, cap, sx, reach) in [(2.0, 0.0, 1.0, 2.0), (2.0, 2.0, 1.0, 2.0 * std::f32::consts::SQRT_2), (0.0, 0.0, 1.0, 8.0), (2.0, 0.0, 4.0, 8.0)] {
            let mut ui = Ui::default();
            let svg = ui.create_element(K_SVG as i32);
            let shape = ui.create_element(K_SHAPE as i32);
            ui.insert(svg, shape, 0);
            for key in [0, 1] {
                ui.set_style_value(svg, key, 1, 100.0);
            }
            ui.set_path_attrs(svg, &nums(&[], &[]));
            ui.set_path_data(shape, Some("M10 10H20"));
            ui.set_path_attrs(shape, &nums(&[(8, 3.0), (9, 255.0), (10, 4.0), (13, cap), (14, join), (24, sx), (25, 0.0), (26, 0.0), (27, 1.0), (28, 0.0), (29, 0.0)], &[]));
            ui.layout(svg, 200.0, 200.0);
            let top = ui.node_box(shape)[1] as f32;
            assert!((10.0 - top - reach).abs() < 1e-4, "join {join} cap {cap} scale {sx}: {top}");
        }
    }

    #[test]
    fn lp20_gradient_count_matches_payload() {
        let max = lapis_path::paint::MAX_STOPS;
        let mut spec = vec![0.0; GradSpec::HEAD + 2 * max];
        spec[0] = 1.0;
        spec[9] = max as f64;
        assert_eq!(GradSpec::parse(&spec).unwrap().record().1.len(), 2 * max);
        for count in [max as f64 + 1.0, f64::MAX, -1.0, 1.5, 0.0] {
            spec[9] = count;
            assert!(GradSpec::parse(&spec).is_none(), "{count}");
        }
    }

    #[test]
    fn gradient_identity_matches_uploaded_precision() {
        let color = 0xff1020ffu32;
        let mut n = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.5, color as f64];
        let g = GradSpec::parse(&n).unwrap();
        n[3] += f64::EPSILON;
        n[10] += f64::EPSILON;
        let rounded = GradSpec::parse(&n).unwrap();
        assert_eq!(g, rounded);
        assert_eq!(g.hash(), rounded.hash());
        let (record, stops) = rounded.record();
        assert_eq!(record.p0, 1.0);
        assert_eq!(stops, &[0.5f32.to_bits(), color]);
        n[11] -= 1.0;
        assert_ne!(g, GradSpec::parse(&n).unwrap());
    }

    #[test]
    fn lp20_path_tail_lengths_cannot_overflow() {
        for k in 30..=32 {
            let mut n = nums(&[], &[]);
            n[k] = f64::MAX;
            assert_eq!(Attrs::from_nums(&n).grads, [None, None]);
        }
    }

    #[test]
    fn geometry_is_validated_at_pixel_precision_without_rounding_paint() {
        let mut n = nums(&[(2, 100.0), (3, 50.0), (6, 3.0), (7, 0xff0000ff_u32 as f64)], &[2.5]);
        n[..2].fill(0.0);
        n[24..30].copy_from_slice(&[1.0, 0.0, 0.0, 1.0, f64::MAX, 0.0]);
        n[2] = f64::MIN_POSITIVE;
        n[10] = f64::MAX;
        let a = Attrs::from_nums(&n);
        assert_eq!(a.fill, Paint::Color(0xff0000ff));
        assert_eq!(a.transform, None);
        assert_eq!(a.view_box, None);
        assert_eq!(a.stroke_width, None);
        assert_eq!(a.dash, [2.5, 2.5]);
    }

    #[test]
    fn view_box_matrix_follows_preserve_aspect_ratio() {
        let mut n = PathNode { attrs: Attrs::from_nums(&nums(&[(0, 0.0), (1, 0.0), (2, 100.0), (3, 50.0)], &[])), ..Default::default() };
        // xMidYMid meet: scaled 2x in a 200 × 200 box, vertically centered
        assert_eq!(n.matrix(0.0, 0.0, 200.0, 200.0), [2.0, 0.0, 0.0, 2.0, 0.0, 50.0]);
        n.attrs.align = 1; // xMinYMin
        assert_eq!(n.matrix(0.0, 0.0, 200.0, 200.0), [2.0, 0.0, 0.0, 2.0, 0.0, 0.0]);
        n.attrs.slice = true; // slice: take the larger ratio
        assert_eq!(n.matrix(0.0, 0.0, 200.0, 200.0)[0], 4.0);
        n.attrs.align = 0; // none: stretch each axis
        assert_eq!(n.matrix(5.0, 6.0, 200.0, 200.0), [2.0, 0.0, 0.0, 4.0, 5.0, 6.0]);
        assert_eq!(n.natural(), [100.0, 50.0]);
    }

    #[test]
    fn paint_precedence_is_style_then_attribute_then_inherited() {
        let red = 0xff0000ff;
        let blue = 0x0000ffff;
        let a = Attrs { fill: Paint::Color(red), ..Default::default() };
        let inh = Layer { fill: Paint::Color(blue), ..Default::default() };
        // Attribute over inherited, style over attribute.
        assert_eq!(resolve(&a, Fields::default(), inh, 0, &no_grad).fill, Some(red));
        assert_eq!(resolve(&a, Fields { fill: Some(blue), ..Default::default() }, Layer::default(), 0, &no_grad).fill, Some(blue));
        // Default: fill black, no stroke; currentColor takes the text color; none is not drawn.
        let d = resolve(&Attrs::default(), Fields::default(), Layer::default(), 0x00ff00ff, &no_grad);
        assert_eq!((d.fill, d.stroke, d.width, d.cap, d.join, d.evenodd), (Some(0x000000ff), None, 1.0, 0, 0, false));
        let c = Attrs { stroke: Paint::Current, fill: Paint::None, stroke_opacity: 0.5, ..Default::default() };
        let r = resolve(&c, Fields::default(), Layer::default(), 0x00ff00ff, &no_grad);
        assert_eq!((r.fill, r.stroke), (None, Some(0x00ff0080)));
        assert_eq!(resolve(&Attrs::default(), Fields { fill: Some(PAINT_CURRENT), ..Default::default() }, Layer::default(), red, &no_grad).fill, Some(red));
    }

    #[test]
    fn geometry_attributes_inherit_through_groups() {
        // Shapes in <G strokeLinecap="round" fillRule="evenodd" stroke="#f00"> that do not set these inherit; ones that do use their own.
        let g = Attrs::from_nums(&nums(&[(8, 3.0), (9, 0xff0000ff_u32 as f64), (13, 1.0), (16, 1.0)], &[]));
        let inh = Layer::of(Fields::default(), Some(&g));
        let child = Attrs::from_nums(&nums(&[], &[]));
        let r = resolve(&child, Fields::default(), inh, 0, &no_grad);
        assert_eq!((r.stroke, r.cap, r.evenodd), (Some(0xff0000ff), 1, true));
        let own = Attrs::from_nums(&nums(&[(13, 2.0), (16, 0.0)], &[]));
        let r = resolve(&own, Fields::default(), inh, 0, &no_grad);
        assert_eq!((r.cap, r.evenodd), (2, false));
        // An ancestor's style field beats the same ancestor's attribute.
        let inh = Layer::of(Fields { stroke: Some(0x0000ffff), ..Default::default() }, Some(&g));
        assert_eq!(resolve(&child, Fields::default(), inh, 0, &no_grad).stroke, Some(0x0000ffff));
    }

    #[test]
    fn dash_arrays_follow_svg() {
        assert_eq!(Attrs::from_nums(&nums(&[], &[4.0, 2.0, 1.0])).dash, vec![4.0, 2.0, 1.0, 4.0, 2.0, 1.0]);
        assert!(Attrs::from_nums(&nums(&[], &[4.0, -1.0])).dash.is_empty());
        assert!(Attrs::from_nums(&nums(&[], &[0.0, 0.0])).dash.is_empty());
    }

    #[test]
    fn path_ids_are_shared_by_content_and_released_at_zero() {
        let mut t = PathTable::default();
        t.set_data(1, "M0 0 L10 10");
        t.set_data(2, "M0 0L10 10");
        assert_eq!(t.uploads.len(), 1, "same content, one upload");
        let id = t.path_id(t.node(1).unwrap());
        assert_eq!(id, t.path_id(t.node(2).unwrap()));
        t.forget(1, 100);
        assert!(t.releases.is_empty());
        t.uploads.clear();
        t.forget(2, 101);
        assert_eq!(t.releases, vec![id]);
        // Parse error: draw the part before it and give the position.
        assert_eq!(t.set_data(3, "M0 0 L10 10 X"), Some(12));
        assert!(t.node(3).unwrap().data.is_some());
        // Clip paths share path ids with paths.
        t.uploads.clear();
        t.set_data(4, "M0 0 H5 V5 Z");
        t.set_clip(5, "M0 0H5V5Z", false);
        assert_eq!(t.uploads.len(), 1);
        t.uploads.clear(); // sent
        t.forget(4, 104);
        t.forget(5, 105);
        assert_eq!(t.releases.len(), 2);
    }

    #[test]
    fn gradients_are_shared_by_content_and_resolved_with_opacity() {
        let spec = [1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 2.0, 0.0, 0xff0000ff_u32 as f64, 1.0, 0x0000ffff_u32 as f64];
        let with = |extra: &[(usize, f64)]| {
            let mut v = nums(extra, &[]);
            v[6] = 4.0;
            v[31] = spec.len() as f64;
            v.extend_from_slice(&spec);
            v
        };
        let mut t = PathTable::default();
        t.set_attrs(1, &with(&[(11, 0.5)]));
        t.set_attrs(2, &with(&[]));
        assert_eq!(t.grad_uploads.len(), 1, "one upload per distinct gradient");
        let a = &t.node(1).unwrap().attrs;
        let Paint::Gradient(h) = a.fill else { panic!("{:?}", a.fill) };
        let id = t.grad_id(h).unwrap();
        let r = resolve(a, Fields::default(), Layer::default(), 0, &|h| t.grad_id(h));
        assert_eq!((r.fill, r.fill_grad), (Some(id << 8 | 128), true));
        // Released only when both nodes no longer use it.
        t.grad_uploads.clear();
        t.set_attrs(1, &nums(&[], &[]));
        assert!(t.grad_releases.is_empty());
        t.forget(2, 102);
        assert_eq!(t.grad_releases, vec![id]);
    }

    #[test]
    fn transforms_compose_parent_first() {
        // rotate(90) then translate(10, 0): child first, parent after
        let rot = [0.0, 1.0, -1.0, 0.0, 0.0, 0.0];
        let tr = [1.0, 0.0, 0.0, 1.0, 10.0, 0.0];
        let m = mul(tr, rot);
        assert_eq!((m[0] * 1.0 + m[4], m[1] * 1.0 + m[5]), (10.0, 1.0));
    }
}
