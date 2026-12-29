//! Session-owned node tree. No managed pointers are stored in node buffers.
//! Text is an owned UTF-16 snapshot (including lone surrogates).
//! JS handlers and attributes belong exclusively to the TS session.
pub(crate) use super::font_key::*;
use super::{extras::*, resolved::*, style::*};
use crate::image::ImageTable;
use std::{collections::HashMap, sync::Arc};
pub(crate) const IDX_BITS: u32 = 24;
pub(crate) const IDX_MASK: u32 = 0xffffff;
pub(crate) const GEN_MAX: u32 = crate::segments::MAX_GEN;
/// Event kinds of the NativeHost CompositorEventKind table (Click = 0 … PointerCancel = 18).
pub(crate) const EVENTS: u32 = 19;
/// The mask bit of CompositorEventKind Wheel (= 8).
const WHEEL_EVENT: u32 = 1 << 8;
pub(crate) const K_FREE: u32 = 0;
pub(crate) const K_TEXT: u32 = 4;
pub(crate) const K_ICON: u32 = 5;
pub(crate) const K_IMAGE: u32 = 6;
pub(crate) const K_INPUT: u32 = 7;
pub(crate) const K_TEXTAREA: u32 = 8;
/// `<Path>` (laid out like an image: a replaced element, natural size from viewBox)
pub(crate) const K_PATH: u32 = 10;
/// `<Svg>` (laid out like `<Path>`; children are shapes outside flex)
pub(crate) const K_SVG: u32 = 11;
/// Shape inside `<Svg>` (`Path` / `Circle` / … / `G`): box computed from geometry by place_shapes in ui/path.rs
pub(crate) const K_SHAPE: u32 = 12;
/// Mount-only insertion point. Never a layout, paint, hit-test or semantics child.
pub(crate) const K_MARKER: u32 = 13;
pub(crate) const F_HOVER: u32 = 16;
pub(crate) const F_INLIST: u32 = 32;
pub(crate) const F_ABSSUB: u32 = 64;
pub(crate) const D_NEW: u32 = 0x100;
pub(crate) const D_STRUCT: u32 = 0x200;
pub(crate) const D_BOX: u32 = 0x400;
pub(crate) const D_PAINT: u32 = 0x800;
pub(crate) const D_TEXT: u32 = 0x1000;
/// A value was taken off the node: its transform is sent again, as the style has it.
pub(crate) const D_REBIND: u32 = 0x80000;
pub(crate) const D_ALL: u32 = 0x1f00 | D_REBIND;
pub(crate) const F_PASS: u32 = 0x2000;
pub(crate) const F_INERT: u32 = 0x4000;
pub(crate) const F_RELPAD: u32 = 0x8000;
/// A `<Link>`: `cursor: pointer` unless it (or a node between it and the target) sets a cursor.
pub(crate) const F_LINK: u32 = 0x10000;
/// A node below has (or had) `touch-target`: the search for one goes in (hit_test.rs).
pub(crate) const F_TOUCHSUB: u32 = 0x20000;
/// The node has a row in `Ui::moves` (moves.rs).
pub(crate) const F_MOVES: u32 = 0x40000;
/// Taffy measures text at a width that went through f32 with this tolerance (less than a layout unit, 1/64 px).
pub(crate) const WRAP_FIT: f64 = 1.0 / 256.0;
/// Painting (`text.rs`, `platform_text.rs`) breaks and truncates lines at the box width plus this tolerance. The Taffy
/// engine writes boxes rounded to 1/64 px: a box sized to its text's own width can be up to 1/128 px narrower
/// than the width the text was measured at, so paint allows that half unit on top of `WRAP_FIT` and never breaks a line
/// the layout kept ("( )" in a calculator key wrapped onto two lines without it).
pub(crate) const PAINT_WRAP_FIT: f64 = 1.0 / 128.0 + WRAP_FIT;
pub(crate) const DISPLAY_FLEX: u32 = 1;
pub(crate) const DISPLAY_NONE: u32 = 2;
/// `grid` (`grid-cols-N` / `grid-rows-N` / `col-span-N`, NATIVE-GRID-1): the compiler's `DISPLAY` table (style.ts) has the same 3.
pub(crate) const DISPLAY_GRID: u32 = 3;
pub(crate) const DIR_COL: u32 = 1;
pub(crate) const ALIGN_START: u32 = 1;
/// Margin mode of `m*-auto` (the other margin modes are 0 px, 2 %, 4 vw, 5 vh, 8 calc; same as PAD_MODE.auto in the compiler's style tables).
pub(crate) const MAR_AUTO: u32 = 9;
pub(crate) const ALIGN_CENTER: u32 = 2;
pub(crate) const ALIGN_END: u32 = 3;
pub(crate) const ALIGN_BASELINE: u32 = 4;
pub(crate) const JUSTIFY_CENTER: u32 = 1;
pub(crate) const JUSTIFY_END: u32 = 2;
pub(crate) const JUSTIFY_BETWEEN: u32 = 3;
pub(crate) const JUSTIFY_AROUND: u32 = 4;
pub(crate) const JUSTIFY_EVENLY: u32 = 5;
pub(crate) const SIZE_FIXED: u32 = 1;
pub(crate) const SIZE_PCT: u32 = 2;
pub(crate) const SIZE_FIT: u32 = 3;
pub(crate) const LEN_PX: u32 = 1;
pub(crate) const LEN_PCT: u32 = 2;
pub(crate) const POS_STATIC: u32 = 0;
pub(crate) const POS_RELATIVE: u32 = 1;
pub(crate) const POS_ABSOLUTE: u32 = 2;
/// `fixed`: positioned against the window; its box is in window coordinates.
pub(crate) const POS_FIXED: u32 = 4;
#[derive(Default)]
pub(crate) struct Node {
    // Generations use 29 bits. Text, measurement and resolved relative pads
    // have their own storage, so the primary row stays within its size budget.
    generation: u32,
    event_mask: u32,
    flags: u32,
    links: [u32; 5],
    base: u16,
    overlays: [u16; 4],
    /// The `data-state` attribute's value id (plan S6.2 (b); 0 = absent or a value no style names). Fills the padding before `style`.
    data_state: u16,
    style: u32,
    pub(super) extras: u32,
    state: u32,
    state2: u32,
    groups: u32,
    peers: u32,
    content: u32,
    image_state: u32,
    node_box: [f32; 4],
    pub(crate) extent: [f32; 2],
    font: u32,
}
/// Scene producer consumes these before clear_dirty; style/size survive slot reuse.
/// `style` is kept only when the removal animates (an exit animation or an opacity transition).
#[derive(Clone)]
pub struct Removed {
    pub handle: i64,
    pub style: Option<StyleProps>,
    pub size: [f64; 2],
}
/// A pure Rust measurement provider. Managed callbacks must be invoked by the
/// host through Function/Pinned with no mutable UI borrow held, never captured here.
pub trait TextMeasure {
    fn shared_shape(&mut self, _text: &[u16], _size: f64, _weight: u32) -> Option<Arc<super::platform_text::Shape>> {
        None
    }
    fn advance(&mut self, code: u32, size: f64, weight: u32) -> f64;
    fn shape(&mut self, _text: &[u16], _size: f64, _weight: u32) -> Option<Vec<f64>> {
        None
    }
    /// A layout starts: shapes unused since the one before may go.
    fn begin_layout(&mut self) {}
    /// Ascent and descent of the face (`weight` is the face key) at `size` (each inline box of a rich
    /// paragraph uses its own font's metrics). None: the embedded faces' metrics.
    fn metrics(&mut self, _size: f64, _weight: u32) -> Option<[f64; 2]> {
        None
    }
}
pub struct EmbeddedFont;
impl TextMeasure for EmbeddedFont {
    fn advance(&mut self, code: u32, size: f64, weight: u32) -> f64 {
        super::text::advance(code, size, weight)
    }
}
pub struct Ui {
    pub(crate) nodes: Vec<Node>,
    kinds: Vec<u8>,
    relative_pads: Vec<[f32; 4]>,
    texts: HashMap<u32, Arc<[u16]>>,
    container_sizes: HashMap<u32, u32>,
    fonts: Vec<[f64; 3]>,
    font_ids: HashMap<[u64; 3], u32>,
    free_fonts: Vec<u32>,
    font_gc_threshold: usize,
    free: Vec<u32>,
    live: u32,
    pub(crate) styles: UiStyle,
    palettes: PaletteTable,
    // Full generational handle owns the lease until cancellation or physical removal.
    exits: HashMap<i64, (u32, Option<[f64; 4]>)>,
    pub(super) exit_updates: HashMap<i64, u32>,
    pub(crate) resolved: ResolvedStyles,
    pub extras: NodeExtras,
    pub images: ImageTable,
    /// Path nodes (by index) and path ids
    pub paths: super::path::PathTable,
    pub(crate) moves: HashMap<u32, super::moves::Moves>,
    /// Where anchored and sticky nodes are, by node slot, for as long as one `UiHitTree::in_frame` lasts.
    pub(super) places: std::cell::RefCell<Option<HashMap<u32, Option<[f64; 2]>>>>,
    dirty: Vec<i64>,
    after_prepare: Option<HashMap<i64, u32>>,
    /// The nodes changed since someone asked (`changes`), until the dirty list is acknowledged.
    changed: Option<Vec<i64>>,
    frames: u64,
    removed_epoch: u64,
    removed: Vec<Removed>,
    pending_images: Vec<i64>,
    pub(crate) vp_w: f64,
    pub(crate) vp_h: f64,
    pub(crate) layout_root: u32,
    pub(super) measure_hook: Option<Box<dyn TextMeasure>>,
    shape_cache: Option<(Vec<u16>, u64, u32, Arc<[f64]>)>,
    /// Counts actual compute calls, so incremental skipping is observable in tests.
    pub computations: u64,
    #[cfg(test)]
    pub layout_passes: usize,
    /// Taffy incremental layout state and per-node side table
    /// (cache, participating children, computed font, written box). Empty before the first layout.
    pub(crate) taffy: super::taffy::State,
    /// Rich paragraphs: the last final layout of each paragraph owner with inline spans or `<Break/>`
    /// (`inline::ParaLayout`, read by painting, hit testing and the text geometry), and the owner of each node inside one.
    pub(crate) paras: HashMap<u32, Arc<super::inline::ParaLayout>>,
    pub(crate) para_of: HashMap<u32, u32>,
    /// Owners that sent an ellipsis and elements that sent a `SetInlinePaint` (so a later frame clears them).
    pub(crate) para_ellipsis: std::collections::HashSet<u32>,
    pub(crate) para_painted: std::collections::HashSet<u32>,
    /// Inline components cut by `line-clamp` or the ellipsis: not painted, not hit, not focusable.
    pub(crate) para_clipped: std::collections::HashSet<u32>,
    /// Development warnings already reported (inline `Text` with block-level properties).
    pub(crate) inline_warned: std::collections::HashSet<String>,
    /// The session whose compositor renders this tree. Woken directly, so a
    /// write never depends on which session the calling thread has entered.
    host: Option<Arc<lapis_host::session::WindowHostEndpoint>>,
}
impl Default for Ui {
    fn default() -> Self {
        Self::new()
    }
}
impl Ui {
    pub fn new() -> Self {
        Self {
            nodes: vec![Node::default()],
            kinds: vec![0],
            relative_pads: Vec::new(),
            texts: HashMap::new(),
            container_sizes: HashMap::new(),
            fonts: vec![[0.0; 3]],
            font_ids: HashMap::new(),
            free_fonts: Vec::new(),
            font_gc_threshold: 256,
            free: Vec::new(),
            live: 0,
            styles: UiStyle::default(),
            palettes: PaletteTable::default(),
            exits: HashMap::new(),
            exit_updates: HashMap::new(),
            resolved: ResolvedStyles::new(),
            extras: NodeExtras::new(),
            images: ImageTable::default(),
            paths: Default::default(),
            moves: HashMap::new(),
            places: Default::default(),
            dirty: Vec::new(),
            after_prepare: None,
            changed: None,
            frames: 0,
            removed_epoch: 0,
            removed: Vec::new(),
            pending_images: Vec::new(),
            vp_w: 0.0,
            vp_h: 0.0,
            layout_root: 0,
            measure_hook: None,
            shape_cache: None,
            computations: 0,
            #[cfg(test)]
            layout_passes: 0,
            taffy: super::taffy::State::from_env(),
            paras: HashMap::new(),
            para_of: HashMap::new(),
            para_ellipsis: std::collections::HashSet::new(),
            para_painted: std::collections::HashSet::new(),
            para_clipped: std::collections::HashSet::new(),
            inline_warned: std::collections::HashSet::new(),
            host: None,
        }
    }
    /// Wake `host` when this tree first gets dirty (None: a tree nobody renders).
    pub fn attach_host(&mut self, host: Option<Arc<lapis_host::session::WindowHostEndpoint>>) {
        self.host = host;
    }
    pub fn index(&self, h: i64) -> u32 {
        if h <= 0 {
            return 0;
        }
        let i = h as u32 & IDX_MASK;
        match self.nodes.get(i as usize) {
            Some(n)
                if i != 0
                    && self.kind_of(i) != K_FREE
                    && i64::from(n.generation) == (h >> IDX_BITS) =>
            {
                i
            }
            _ => 0,
        }
    }
    pub fn need(&self, h: i64) -> u32 {
        let i = self.index(h);
        assert_ne!(
            i, 0,
            "lapis: invalid node handle (deleted or never created)"
        );
        i
    }
    pub fn handle_of(&self, i: u32) -> i64 {
        i64::from(i) + (i64::from(self.nodes[i as usize].generation) << IDX_BITS)
    }
    pub fn resolve(&self, handle: crate::segments::NodeHandle) -> Option<i64> {
        let slot = handle.slot();
        let node = self.nodes.get(slot as usize)?;
        (self.kind_of(slot) != K_FREE && node.generation == handle.generation())
            .then(|| self.handle_of(slot))
    }
    pub fn valid(&self, h: i64) -> bool {
        self.index(h) != 0
    }
    pub fn kind_of(&self, i: u32) -> u32 {
        u32::from(self.kinds[i as usize])
    }
    pub fn flags_of(&self, i: u32) -> u32 {
        self.nodes[i as usize].flags
    }
    pub fn set_flags(&mut self, i: u32, flags: u32) {
        self.nodes[i as usize].flags = flags;
    }
    /// Tree consumers see the same order as if the mount anchors had never been inserted.
    #[inline]
    pub fn link(&self, col: u32, i: u32) -> u32 {
        let mut n = self.raw_link(col, i);
        if col != 0 {
            let step = if col == 1 || col == 3 { 3 } else { 4 };
            while self.kind_of(n) == K_MARKER {
                n = self.raw_link(step, n);
            }
        }
        n
    }
    fn raw_link(&self, col: u32, i: u32) -> u32 {
        self.nodes[i as usize].links[col as usize]
    }
    fn set_link(&mut self, col: u32, i: u32, v: u32) {
        self.nodes[i as usize].links[col as usize] = v;
    }
    pub(crate) fn layout_box(&self, i: u32) -> [f32; 4] {
        self.nodes[i as usize].node_box
    }
    pub fn box_at(&self, i: u32, k: u32) -> f64 {
        self.nodes[i as usize].node_box[k as usize] as f64
    }
    pub fn set_box_at(&mut self, i: u32, k: u32, v: f64) {
        self.nodes[i as usize].node_box[k as usize] = v as f32;
    }
    pub(crate) fn write_box(&mut self, i: u32, b: [f32; 4]) {
        let node = &mut self.nodes[i as usize];
        if node.node_box != b {
            node.node_box = b;
            self.touch(i, D_BOX);
        }
    }
    pub fn cs(&self, i: u32) -> &StyleProps {
        self.resolved.props(self.nodes[i as usize].style)
    }
    /// The effective style of slot `i`.
    pub fn props_at(&self, i: u32) -> &StyleProps {
        self.resolved.props(self.nodes[i as usize].style)
    }
    /// CSS `visibility` is inherited: the nearest element (from `i`; a text node starts at its parent) that sets it decides.
    pub fn invisible_at(&self, i: u32) -> bool {
        self.declared_at(i, M_VISIBILITY).is_some_and(|s| s.visibility == 1)
    }
    /// CSS `pointer-events` is inherited the same way.
    pub fn pointer_none_at(&self, i: u32) -> bool {
        self.declared_at(i, M_POINTEREVENTS).is_some_and(|s| s.pointer_events == 1)
    }
    fn declared_at(&self, i: u32, bit: u32) -> Option<&StyleProps> {
        let mut p = if self.kind_of(i) == K_TEXT { self.link(0, i) } else { i };
        while p != 0 {
            let s = self.props_at(p);
            if s.mask3 & bit != 0 {
                return Some(s);
            }
            p = self.link(0, p);
        }
        None
    }
    /// CSS `cursor` is inherited: the nearest element (from `i`; a text node starts at its parent) that sets it decides;
    /// 0 (auto) when none does. The value is the index in the compiler's CURSOR table.
    pub fn cursor_at(&self, i: u32) -> u32 {
        let mut p = if self.kind_of(i) == K_TEXT { self.link(0, i) } else { i };
        while p != 0 {
            let s = self.props_at(p);
            if s.mask3 & M_CURSOR != 0 {
                return s.cursor as u32;
            }
            // a link's UA style (`a:any-link { cursor: pointer }`)
            if self.flags_of(p) & F_LINK != 0 {
                return CURSOR_POINTER;
            }
            p = self.link(0, p);
        }
        0
    }
    /// Effective CSS `user-select` (0 auto, 1 none, 2 text, 3 all): from the nearest element that set it (text nodes start at the parent);
    /// `auto` is text (contain) inside an input, else inherits from the parent; auto when nobody set it.
    pub fn user_select(&self, h: i64) -> u32 {
        if h == 0 || !self.valid(h) {
            return 0;
        }
        let i = self.need(h);
        let mut p = if self.kind_of(i) == K_TEXT { self.link(0, i) } else { i };
        while p != 0 {
            let s = self.props_at(p);
            if s.mask3 & M_USERSELECT != 0 && s.user_select != 0 {
                return s.user_select as u32;
            }
            if matches!(self.kind_of(p), K_INPUT | K_TEXTAREA) {
                return 2;
            }
            p = self.link(0, p);
        }
        0
    }
    /// CSS `caret-color` (0xRRGGBBAA, inherited as in CSS); None = auto (theme token `caret`, else text color); alpha 0 = transparent, no caret.
    pub fn caret_color(&self, h: i64) -> Option<u32> {
        if h == 0 || !self.valid(h) {
            return None;
        }
        let mut p = self.need(h);
        while p != 0 {
            let s = self.props_at(p);
            if s.mask3 & M_CARETCOLOR != 0 {
                return Some(s.caret_color);
            }
            p = self.link(0, p);
        }
        None
    }
    /// The effective `cursor` of handle `h` (0 for an invalid handle or 0).
    pub fn cursor(&self, h: i64) -> u32 {
        if h == 0 || !self.valid(h) {
            return 0;
        }
        self.cursor_at(self.need(h))
    }
    pub fn style(&self, h: i64) -> &StyleProps {
        self.resolved.props(self.nodes[self.need(h) as usize].style)
    }
    pub fn node_box(&self, h: i64) -> [f64; 4] {
        self.layout_box(self.need(h)).map(f64::from)
    }
    pub fn extent(&self, h: i64) -> [f64; 2] {
        self.nodes[self.need(h) as usize].extent.map(f64::from)
    }
    pub fn font_key(&self, h: i64) -> [f64; 3] {
        self.fonts[self.nodes[self.need(h) as usize].font as usize]
    }
    pub fn text(&self, h: i64) -> &[u16] {
        self.texts.get(&self.need(h)).map_or(&[], |text| text)
    }
    pub fn kind(&self, h: i64) -> u32 {
        if self.index(h) == 0 {
            0
        } else {
            self.kind_of(self.index(h))
        }
    }
    pub fn parent(&self, h: i64) -> i64 {
        self.related(h, 0)
    }
    pub fn first_child(&self, h: i64) -> i64 {
        self.related(h, 1)
    }
    pub fn next_sibling(&self, h: i64) -> i64 {
        self.related(h, 3)
    }
    /// Host structural queries include anchors, unlike rendering and editing.
    #[cfg(any(feature = "rt", test))]
    pub(crate) fn mount_link(&self, h: i64, k: u32) -> i64 {
        self.handle_of(self.raw_link(k, self.need(h)))
    }
    fn related(&self, h: i64, k: u32) -> i64 {
        let i = self.link(k, self.need(h));
        if i == 0 {
            0
        } else {
            self.handle_of(i)
        }
    }
    pub fn live_count(&self) -> u32 {
        self.live
    }
    #[cfg(test)]
    pub(crate) fn memory_stat(&self, field: i32) -> usize {
        let node_size = size_of::<Node>();
        let pad_size = size_of::<[f32; 4]>();
        match field {
            0 => node_size + 1 + usize::from(!self.relative_pads.is_empty()) * pad_size,
            2 => node_size * self.nodes.len() + self.kinds.len() + pad_size * self.relative_pads.len(),
            6 => self.nodes.len(),
            _ => 0,
        }
    }
    pub fn dirty(&self) -> &[i64] {
        &self.dirty
    }
    pub fn removed(&self) -> &[Removed] {
        &self.removed
    }
    pub fn dirty_flags(&self, h: i64) -> u32 {
        self.flags_of(self.need(h)) & D_ALL
    }
    pub fn touch(&mut self, i: u32, bits: u32) {
        if self.kind_of(i) == K_MARKER { return; }
        if self.flags_of(i) & F_INLIST == 0 {
            let was_empty = self.dirty.is_empty();
            self.dirty.push(self.handle_of(i));
            if was_empty {
                if let Some(host) = &self.host { host.wake(); }
            }
        }
        let h = self.handle_of(i);
        if let Some(after_prepare) = &mut self.after_prepare {
            *after_prepare.entry(h).or_default() |= bits;
        }
        if let Some(changed) = &mut self.changed {
            if changed.last() != Some(&h) { changed.push(h); }
        }
        self.nodes[i as usize].flags |= bits | F_INLIST;
    }
    pub fn mark_layout(&mut self, i: u32) {
        if self.taffy.active() {
            self.taffy_mark(i);
        }
    }
    pub fn paint_subtree(&mut self, i: u32) {
        self.touch(i, D_PAINT);
        let mut c = self.link(1, i);
        while c != 0 {
            self.paint_subtree(c);
            c = self.link(3, c);
        }
    }
    /// The compositor keeps what lets a pointer through in each box: send those of the subtree again.
    fn box_subtree(&mut self, i: u32) {
        self.touch(i, D_BOX);
        let mut c = self.link(1, i);
        while c != 0 {
            self.box_subtree(c);
            c = self.link(3, c);
        }
    }
    /// A box moved without a layout: when it left its parent, hit testing has to look outside the ancestors' boxes.
    fn mark_outside(&mut self, i: u32) {
        let [x, y, w, h] = self.nodes[i as usize].node_box;
        let mut p = self.link(0, i);
        if p == 0 { return; }
        let [_, _, pw, ph] = self.nodes[p as usize].node_box;
        if x >= 0.0 && y >= 0.0 && x + w <= pw && y + h <= ph { return; }
        while p != 0 {
            self.nodes[p as usize].flags |= F_ABSSUB;
            p = self.link(0, p);
        }
    }
    /// A point in this frame's changes, for `changed_since`.
    pub(crate) fn changes(&mut self) -> (u64, usize) {
        let n = self.changed.get_or_insert_with(Vec::new);
        // The next change is a new entry, also when it is to the node changed last.
        n.push(0);
        (self.frames, n.len())
    }
    /// Whether `root` or anything in it changed after `at`; true when `at` is from another frame.
    pub(crate) fn changed_since(&self, at: (u64, usize), root: i64) -> bool {
        let Some(changed) = self.changed.as_ref().filter(|_| at.0 == self.frames) else { return true };
        let root = self.index(root);
        changed[at.1..].iter().any(|&h| {
            let mut i = self.index(h);
            while i != 0 && i != root { i = self.link(0, i); }
            i != 0
        })
    }
    pub fn clear_dirty(&mut self) {
        self.after_prepare = None;
        self.removed_epoch = self.removed_epoch.wrapping_add(1);
        self.acknowledge_dirty(self.removed.len());
    }
    pub(crate) fn removed_epoch(&self) -> u64 {
        self.removed_epoch
    }
    pub(crate) fn track_later_writes(&mut self) {
        self.after_prepare = Some(HashMap::new());
    }
    pub(crate) fn cancel_later_writes(&mut self) {
        self.after_prepare = None;
    }
    pub(crate) fn acknowledge_dirty(&mut self, removed: usize) {
        // Only edits between successful preparation and publication need a
        // second mask. Keep the common case allocation-free.
        let later = self.after_prepare.take().unwrap_or_default();
        self.changed = None;
        self.frames += 1;
        let mut kept = 0;
        for index in 0..self.dirty.len() {
            let h = self.dirty[index];
            let i = self.index(h);
            if i == 0 { continue; }
            let node = &mut self.nodes[i as usize];
            node.flags &= !(D_ALL | F_INLIST);
            if let Some(bits) = later.get(&h) {
                node.flags |= bits | F_INLIST;
                self.dirty[kept] = h;
                kept += 1;
            } else {
                self.exit_updates.remove(&h);
            }
        }
        self.dirty.truncate(kept);
        let n = removed.min(self.removed.len());
        self.removed.drain(..n);
    }
    fn alloc(&mut self, kind: u32) -> u32 {
        let i = if let Some(i) = self.free.pop() {
            i
        } else {
            assert!(
                self.nodes.len() <= IDX_MASK as usize,
                "lapis: too many nodes"
            );
            self.nodes.push(Node::default());
            self.kinds.push(0);
            if !self.relative_pads.is_empty() {
                self.relative_pads.push([0.0; 4]);
            }
            (self.nodes.len() - 1) as u32
        };
        let generation = self.nodes[i as usize].generation.max(1);
        self.nodes[i as usize] = Node {
            generation,
            style: DEFAULT_STYLE,
            state2: if kind == K_TEXT { 0 } else { H_EMPTY },
            ..Node::default()
        };
        self.kinds[i as usize] = kind as u8;
        self.taffy.nodes.reuse(i, kind);
        self.resolved.add_ref(DEFAULT_STYLE);
        self.live += 1;
        self.touch(i, D_NEW);
        i
    }
    pub fn create_element(&mut self, kind: i32) -> i64 {
        // 9 = <Break/>: a forced line break inside a paragraph, an empty box elsewhere; 10 = <Path>, 11 = <Svg>, 12 = an <Svg> shape
        assert!(
            (1..=K_MARKER as i32).contains(&kind) && kind != 4,
            "lapis: unknown element kind"
        );
        let i = self.alloc(kind as u32);
        self.handle_of(i)
    }
    pub fn create_text(&mut self, text: impl Into<Arc<[u16]>>) -> i64 {
        let i = self.alloc(K_TEXT);
        self.texts.insert(i, text.into());
        self.handle_of(i)
    }
    pub fn set_text(&mut self, h: i64, text: impl Into<Arc<[u16]>>) {
        let i = self.need(h);
        assert_eq!(self.kind_of(i), K_TEXT);
        self.texts.insert(i, text.into());
        self.mark_layout(i);
        self.touch(i, D_TEXT);
        // Other nodes of the same inline run are laid out and painted again.
        self.dirty_inline(i, false);
    }
    /// Owned controlled text for input (7) / textarea (8), without a child node.
    pub fn set_field_text(&mut self, h: i64, text: impl Into<Arc<[u16]>>) -> Result<(), &'static str> {
        let i = self.index(h);
        if i == 0 || !matches!(self.kind_of(i), K_INPUT | K_TEXTAREA) {
            return Err("lapis: field text requires an input or textarea");
        }
        self.texts.insert(i, text.into());
        self.mark_layout(i);
        self.touch(i, D_TEXT);
        Ok(())
    }
    fn container_state(&self, i: u32) -> u32 {
        let mut parent = self.link(0, i);
        while parent != 0 {
            if self.style(self.handle_of(parent)).container_type != 0 {
                return self.container_sizes.get(&parent).copied().unwrap_or(0);
            }
            parent = self.link(0, parent);
        }
        0
    }
    fn refresh_container_descendants(&mut self, i: u32) {
        let mut c = self.link(1, i);
        while c != 0 {
            self.restyle(c);
            if self.style(self.handle_of(c)).container_type == 0 {
                self.refresh_container_descendants(c);
            }
            c = self.link(3, c);
        }
    }
    pub(crate) fn resolve_container(&mut self, i: u32, width: f64) {
        if self.style(self.handle_of(i)).container_type == 0 { return; }
        let bits = self.styles.container_bits(width);
        if self.container_sizes.insert(i, bits) != Some(bits) {
            self.refresh_container_descendants(i);
        }
    }
    // Splice only sibling links. Relocation must not enter removal, retire
    // the handle, close an editor or reset the node's live scroll state.
    fn unlink_siblings(&mut self, i: u32) {
        let p = self.link(0, i);
        if p == 0 {
            return;
        }
        let pv = self.raw_link(4, i);
        let nx = self.raw_link(3, i);
        if pv != 0 {
            self.set_link(3, pv, nx);
        } else {
            self.set_link(1, p, nx);
        }
        if nx != 0 {
            self.set_link(4, nx, pv);
        } else {
            self.set_link(2, p, pv);
        }
        self.moves_linked(i, p, false);
        // Keep moving a marker O(1), even among adjacent empty blocks.
        let neighbors = (self.kind_of(i) != K_MARKER).then(|| (self.link(4, i), self.link(3, i)));
        self.set_link(0, i, 0);
        self.set_link(4, i, 0);
        self.set_link(3, i, 0);
        let Some((pv, nx)) = neighbors else { return };
    // Removing a text node: the runs on both sides shrink (the run head may change); removing an element between two runs merges them.
        if self.kind_of(i) == K_TEXT {
            self.dirty_inline(pv, true);
            self.dirty_inline(nx, true);
        } else {
            self.dirty_inline(pv, false);
        }
        self.mark_layout(p);
        self.touch(p, D_STRUCT);
        self.restructure(p);
        self.push_peers(p);
        if self.nodes[i as usize].state2 & H_FOCUS_WITHIN != 0 {
            self.refresh_focus_within(p);
        }
    }
    /// `i` is a touch target or has one below: tell its ancestors.
    fn mark_touch(&mut self, i: u32) {
        let mut p = self.link(0, i);
        while p != 0 && self.nodes[p as usize].flags & F_TOUCHSUB == 0 {
            self.nodes[p as usize].flags |= F_TOUCHSUB;
            p = self.link(0, p);
        }
    }
    pub fn insert(&mut self, parent: i64, child: i64, before: i64) {
        let p = self.need(parent);
        let c = self.need(child);
        assert!(
            ![K_TEXT, K_ICON, K_IMAGE, K_PATH, K_MARKER].contains(&self.kind_of(p)),
            "lapis: insert into a leaf"
        );
        let mut a = p;
        while a != 0 {
            assert_ne!(a, c, "lapis: insert would create a cycle");
            a = self.link(0, a);
        }
        let b = if before == 0 {
            0
        } else {
            let b = self.need(before);
            if b == c {
                return;
            }
            assert_eq!(self.link(0, b), p, "lapis: before is not a child of parent");
            b
        };
        if self.link(0, c) == p && self.raw_link(3, c) == b { return; }
        // a node that moves may come under or leave an inherited visibility or pointer-events
        let through = (self.link(0, c) != 0).then(|| (self.invisible_at(c), self.pointer_none_at(c)));
        self.unlink_siblings(c);
        self.set_link(0, c, p);
        if self.nodes[c as usize].flags & F_TOUCHSUB != 0 || self.kind_of(c) != K_TEXT && self.cs(c).touch_min > 0.0 { self.mark_touch(c); }
        self.moves_linked(c, p, true);
        if b == 0 {
            let l = self.raw_link(2, p);
            self.set_link(4, c, l);
            self.set_link(3, c, 0);
            if l != 0 {
                self.set_link(3, l, c);
            } else {
                self.set_link(1, p, c);
            }
            self.set_link(2, p, c);
        } else {
            let pv = self.raw_link(4, b);
            self.set_link(4, c, pv);
            self.set_link(3, c, b);
            self.set_link(4, b, c);
            if pv != 0 {
                self.set_link(3, pv, c);
            } else {
                self.set_link(1, p, c);
            }
        }
        if self.kind_of(c) == K_MARKER { return; }
        self.restyle(c);
        if through.is_some_and(|was| was != (self.invisible_at(c), self.pointer_none_at(c))) {
            self.box_subtree(c);
        }
        self.refresh_container_descendants(c);
        self.mark_layout(c);
        self.touch(c, D_STRUCT);
        self.touch(p, D_STRUCT);
        // An inserted node joins or splits adjacent inline text.
        if self.kind_of(c) == K_TEXT {
            self.dirty_inline(c, false);
        } else {
            let (pv, nx) = (self.link(4, c), self.link(3, c));
            if pv != 0 && nx != 0 && self.kind_of(pv) == K_TEXT && self.kind_of(nx) == K_TEXT {
                self.dirty_inline(pv, true);
                self.dirty_inline(nx, true);
            }
        }
        if self.styles.group_count() != 0 {
            let base = self.group_base(p);
            self.set_group_bits(c, base);
        }
        self.restructure(p);
        self.push_peers(p);
        if self.nodes[c as usize].state2 & H_FOCUS_WITHIN != 0 {
            self.refresh_focus_within(p);
        }
    }
    fn free_subtree(&mut self, i: u32) {
        let mut c = self.raw_link(1, i);
        while c != 0 {
            let nx = self.raw_link(3, c);
            self.free_subtree(c);
            c = nx;
        }
        // a paragraph going with its owner: what it cut may live on elsewhere
        self.drop_para(i);
        let n = &self.nodes[i as usize];
        self.resolved.release(n.style);
        if n.extras != 0 {
            self.extras.destroy(n.extras);
        }
        if self.kind_of(i) == K_IMAGE && n.content != 0 {
            self.images.release(n.content);
        }
        // Path nodes (<Path>, <Svg>, shapes) and clip paths of any node
        if !self.paths.is_empty() {
            let group = super::scene::group_id(self.handle_of(i) as u32);
            self.paths.forget(i, group);
        }
        self.exits.remove(&self.handle_of(i));
        self.exit_updates.remove(&self.handle_of(i));
        self.palettes.remove(&self.handle_of(i));
        let reusable = n.generation < GEN_MAX;
        let generation = n.generation + u32::from(reusable);
        self.nodes[i as usize] = Node {
            generation,
            ..Node::default()
        };
        self.kinds[i as usize] = 0;
        self.moves.remove(&i);
        self.texts.remove(&i);
        self.container_sizes.remove(&i);
        self.taffy.nodes.release(i);
        self.para_of.remove(&i);
        self.para_ellipsis.remove(&i);
        self.para_painted.remove(&i);
        self.para_clipped.remove(&i);
        if let Some(pads) = self.relative_pads.get_mut(i as usize) {
            *pads = [0.0; 4];
        }
        if reusable { self.free.push(i); }
        self.live -= 1;
    }
    pub fn remove(&mut self, h: i64) {
        let i = self.need(h);
        self.unlink_siblings(i);
        if self.kind_of(i) == K_MARKER { return self.free_subtree(i); }
        let st = self.cs(i);
        let animates = st.animation as u32 == ANIM_EXIT || st.transition as u32 & super::scene::T_OPACITY != 0;
        let style = (self.kind_of(i) != K_TEXT && animates && !self.exits.contains_key(&h)).then(|| st.clone());
        self.removed.push(Removed {
            handle: h,
            style,
            size: [self.box_at(i, 2), self.box_at(i, 3)],
        });
        self.free_subtree(i);
    }
    fn extra(&mut self, i: u32) -> u32 {
        if self.nodes[i as usize].extras == 0 {
            self.nodes[i as usize].extras = self.extras.create();
        }
        self.nodes[i as usize].extras
    }
    pub fn set_event_mask(&mut self, h: i64, mask: u32) {
        let i = self.need(h);
        let mask = mask & ((1 << EVENTS) - 1);
        let changed = self.nodes[i as usize].event_mask ^ mask;
        self.nodes[i as usize].event_mask = mask;
        // The box carries BoxFlag::Wheel to T0 (ask before scroll).
        if changed & WHEEL_EVENT != 0 {
            self.touch(i, D_BOX);
        }
    }
    /// A wheel listener is registered on node `i` (CompositorEventKind Wheel).
    pub(crate) fn wheel_listener_at(&self, i: u32) -> bool {
        self.nodes[i as usize].event_mask & WHEEL_EVENT != 0
    }
    pub fn event_mask(&self, h: i64) -> u32 {
        self.nodes[self.need(h) as usize].event_mask
    }
    pub fn set_anchor(&mut self, h: i64, anchor: Anchor) -> Result<(), &'static str> {
        let i = self.index(h);
        if i == 0 || (anchor.handle != 0 && !self.valid(anchor.handle as i64)) {
            return Err("lapis: invalid anchor handle");
        }
        if anchor.placement & !511 != 0 || (anchor.placement >> 2) & 3 == 3 {
            return Err("lapis: invalid anchor placement");
        }
        if !anchor.gap.is_finite() || !anchor.padding.is_finite() || anchor.padding < 0.0 || anchor.rect.iter().any(|v| !v.is_finite()) {
            return Err("lapis: invalid anchor spacing");
        }
        // Following targets and their containing blocks must never lead back to
        // the overlay. Bound traversal also rejects an already cyclic chain.
        let mut pending = vec![self.index(anchor.handle as i64)];
        let mut seen = std::collections::HashSet::new();
        while let Some(target) = pending.pop() {
            if target == 0 { continue; }
            if target == i { return Err("lapis: cyclic anchor"); }
            if !seen.insert(target) { continue; }
            pending.push(self.link(0, target));
            let linked = self.anchor(self.handle_of(target)).handle;
            if linked != 0 { pending.push(self.index(linked as i64)); }
        }
        let x = self.extra(i);
        let limited = self.extras.fit_limit(x).is_some();
        self.extras.set_anchor(x, anchor);
        if limited && self.extras.fit_limit(x).is_none() { self.mark_layout(i); }
        self.touch(i, D_PAINT | D_BOX);
        Ok(())
    }
    pub fn anchor(&self, h: i64) -> Anchor {
        let x = self.nodes[self.need(h) as usize].extras;
        if x == 0 {
            Anchor::default()
        } else {
            self.extras.anchor(x)
        }
    }
    pub fn set_icon(&mut self, h: i64, icon: u32) {
        let i = self.need(h);
        assert_eq!(self.kind_of(i), K_ICON);
        assert!(icon as usize <= crate::atlas::MAX_ICONS);
        if self.nodes[i as usize].content != icon {
            self.nodes[i as usize].content = icon;
            self.touch(i, D_PAINT);
        }
    }
    pub fn icon(&self, h: i64) -> u32 {
        self.content(h, K_ICON)
    }
    pub fn mark_image_pending(&mut self, h: i64) {
        let i = self.need(h);
        assert_eq!(self.kind_of(i), K_IMAGE);
        self.nodes[i as usize].image_state = 1;
        self.pending_images.push(h);
    }
    pub fn pending_images(&self) -> &[i64] {
        &self.pending_images
    }
    pub fn clear_pending_images(&mut self) {
        self.pending_images.clear();
    }
    pub fn set_image(&mut self, h: i64, id: u32, state: u32) {
        let i = self.need(h);
        assert_eq!(self.kind_of(i), K_IMAGE);
        self.nodes[i as usize].image_state = state;
        let old = self.nodes[i as usize].content;
        if old == id {
            return;
        }
        if id != 0 {
            self.images.add_ref(id);
        }
        if old != 0 {
            self.images.release(old);
        }
        self.nodes[i as usize].content = id;
        self.mark_layout(i);
        self.touch(i, D_PAINT);
    }
    pub fn image(&self, h: i64) -> u32 {
        self.content(h, K_IMAGE)
    }
    fn content(&self, h: i64, kind: u32) -> u32 {
        let i = self.need(h);
        if self.kind_of(i) == kind {
            self.nodes[i as usize].content
        } else {
            0
        }
    }
    pub fn image_state(&self, h: i64) -> i32 {
        let i = self.need(h);
        if self.kind_of(i) == K_IMAGE {
            self.nodes[i as usize].image_state as i32
        } else {
            -1
        }
    }
    pub fn natural_size(&self, i: u32, k: u32) -> f64 {
        if self.kind_of(i) == K_PATH || self.kind_of(i) == K_SVG {
            return self.paths.node(i).map_or(0.0, |n| n.natural()[k.min(1) as usize] as f64);
        }
        if self.kind_of(i) != K_IMAGE {
            return 0.0;
        }
        let (w, h) = self.images.natural(self.nodes[i as usize].content);
        if k == 0 {
            w
        } else {
            h
        }
    }
    fn merged(&mut self, i: u32, starting: bool) -> StyleProps {
        let n = &self.nodes[i as usize];
        let mut ids = vec![n.base as u32];
        ids.extend(n.overlays.map(u32::from));
        let x = n.extras;
        let data_state = n.data_state;
        let mut p = StyleProps::reset();
        self.styles.starting_on(starting);
        let lease = self.exits.get(&self.handle_of(i));
        self.styles.ending_mode = lease.is_some();
        let palette = self.palettes.get(&self.handle_of(i));
        self.styles.merge_scoped(&mut p, &ids, self.state_of(i), self.state_of2(i), self.container_state(i), data_state, palette);
        if x != 0 {
            self.styles
                .apply_inline(&mut p, self.extras.inline(x), true);
        }
        self.styles.finish(&mut p);
        self.styles.units(&mut p);
        if x != 0 {
            self.styles
                .apply_inline(&mut p, self.extras.inline(x), false);
        }
        let explicit = p.mask & B_OUTLINECOLOR != 0;
        self.styles.default_focus_ring(&mut p, self.state_of(i));
        if !explicit && p.mask & B_OUTLINECOLOR != 0 {
            if let Some(v) = palette.and_then(|row| row.get(20, self.is_dark())) { p.outline_color = v as u32; }
        }
        self.styles.ending_mode = false;
        if let Some((_, Some(rect))) = lease {
            for (key, v) in [2, 3, 0, 1].into_iter().zip(rect) {
                self.styles.apply_prop(&mut p, key, 1, *v);
            }
            self.styles.apply_prop(&mut p, 9, 1, POS_ABSOLUTE as f64);
        }
        self.styles.starting_on(false);
        p
    }
    pub fn starting_style(&mut self, h: i64) -> Option<StyleProps> {
        let i = self.need(h);
        if self.kind_of(i) == K_TEXT || !self.styles.starting_used() {
            return None;
        }
        let p = self.merged(i, true);
        if p.content_key() == self.cs(i).content_key() {
            None
        } else {
            Some(p)
        }
    }
    pub fn restyle(&mut self, i: u32) {
        if self.kind_of(i) == K_TEXT {
            return;
        }
        let old_id = self.nodes[i as usize].style;
        let old = self.cs(i).clone();
        let node = &self.nodes[i as usize];
        let x = node.extras;
        let private = (x != 0 && self.extras.inline(x).count() != 0) || self.palettes.contains_key(&self.handle_of(i)) || self.exits.contains_key(&self.handle_of(i));
        let id = if private {
            let id = if self.resolved.is_private(old_id) {
                old_id
            } else {
                let id = self.resolved.new_private(old_id);
                self.resolved.release(old_id);
                self.nodes[i as usize].style = id;
                id
            };
            let new = self.merged(i, false);
            if new.content_key() == old.content_key() {
                return;
            }
            *self.resolved.private_props_mut(id) = new;
            id
        } else {
            let ov = node.overlays;
            let key = [
                node.base as u64
                    | (ov[0] as u64) << 16
                    | (ov[1] as u64) << 32
                    | (ov[2] as u64) << 48,
                // the data-state value id is part of the condition (plan S6.2 (b)): bits 16–31, between overlay 3 and the container state
                ov[3] as u64 | (node.data_state as u64) << 16 | (self.container_state(i) as u64) << 32,
                self.state_of(i) as u64 | (self.state_of2(i) as u64) << 32,
            ];
            let mut id = self.resolved.find(key);
            if id == 0 {
                let p = self.merged(i, false);
                id = self.resolved.intern(&p);
                self.resolved.put(key, id);
            }
            if id == old_id {
                return;
            }
            self.resolved.add_ref(id);
            self.resolved.release(old_id);
            id
        };
        self.nodes[i as usize].style = id;
        let new = self.cs(i).clone();
        if new.rel as u32 & REL_PAD != 0 {
            self.nodes[i as usize].flags |= F_RELPAD;
        } else {
            self.nodes[i as usize].flags &= !F_RELPAD;
        }
        if new.touch_min > 0.0 { self.mark_touch(i); }
        if old.groups != new.groups {
            self.push_groups(i);
        }
        if old.peers != new.peers {
            self.push_peers(self.link(0, i));
        }
        if old.changed(&new, [0, 0, M_VISIBILITY | M_POINTEREVENTS, 0]) {
            self.box_subtree(i);
        }
        const LAYOUT3: u32 = M_CONTAINERTYPE | M_FIELDSIZING | M_BORDERT | M_BORDERR | M_BORDERB | M_BORDERL;
        if old.changed(&new, [LAYOUT_BITS, LAYOUT_BITS2, LAYOUT3, LAYOUT_BITS4]) {
            self.mark_layout(i);
        }
        // Inherited declarations publish descendant paint ops even when the
        // effective value is unchanged. T0 can still retain glyph geometry.
        if (old.mask | new.mask) & INHERITED_BITS != 0
            || (old.mask2 | new.mask2) & INHERITED_BITS2 != 0
            || (old.mask4 | new.mask4) & INHERITED_BITS4 != 0
            || old.changed(&new, [0, 0, M_VISIBILITY, 0])
        {
            self.paint_subtree(i);
        } else {
            self.touch(i, D_PAINT);
        }
        if (old.overflow_x, old.overflow_y, old.position, old.overflow_anchor, old.display)
            != (new.overflow_x, new.overflow_y, new.position, new.overflow_anchor, new.display) {
            self.touch(i, D_BOX);
        }
        if old.container_type != new.container_type {
            self.refresh_container_descendants(i);
        }
        let p = self.link(0, i);
        if ((old.position == 0) != (new.position == 0) || old.z_index != new.z_index) && p != 0 {
            self.touch(i, D_STRUCT);
            self.touch(p, D_STRUCT);
        }
    }
    pub fn set_style(&mut self, h: i64, id: i32) {
        let i = self.need(h);
        assert_ne!(self.kind_of(i), K_TEXT);
        self.nodes[i as usize].base = id as u16;
        self.restyle(i);
    }
    pub fn set_style_flag(&mut self, h: i64, id: i32, on: bool) {
        let i = self.need(h);
        assert_ne!(self.kind_of(i), K_TEXT);
        let ov = &mut self.nodes[i as usize].overlays;
        let at = ov.iter().rposition(|v| *v as u32 == id as u32);
        if on {
            if at.is_some() {
                return;
            }
            let k = ov
                .iter()
                .position(|v| *v == 0)
                .expect("lapis: more than 4 conditional styles on one node");
            ov[k] = id as u16;
        } else {
            let Some(k) = at else {
                return;
            };
            ov.copy_within(k + 1.., k);
            ov[3] = 0;
        }
        self.restyle(i);
    }
    pub fn set_style_value(&mut self, h: i64, prop: u32, mode: u32, v: f64) {
        assert!(
            super::environment::valid_style(prop, mode, v),
            "lapis: bad property or unit"
        );
        let i = self.need(h);
        assert_ne!(self.kind_of(i), K_TEXT);
        if prop == super::environment::AVOIDANCE {
            let policy = super::environment::Avoidance::from_value(if mode == 0 { 0. } else { v });
            let x = self.extra(i);
            if self.extras.avoidance(x) != policy {
                self.extras.set_avoidance(x, policy);
                self.touch(i, D_BOX);
            }
            return;
        }
        let x = self.nodes[i as usize].extras;
        let old = if x == 0 {
            None
        } else {
            self.extras.inline(x).find(prop).copied()
        };
        if mode != 0 {
            if let Some(old) = old {
                if old.mode == mode && old.value == v {
                    return;
                }
                let paint = if prop < 32 {
                    SV_PAINT_LO & (1 << prop) != 0
                } else {
                    prop < 64 && SV_PAINT_HI & (1 << (prop - 32)) != 0
                };
                let id = self.nodes[i as usize].style;
                if paint && self.resolved.is_private(id) {
                    self.extras.inline_mut(x).set(prop, mode, v);
                    // borderRadius clears the single corners (the shorthand); the node's own inline corners still win
                    let corners: Vec<_> = if prop == SV_BORDER_RADIUS {
                        (SV_RADIUS_TL..=SV_RADIUS_BL).filter_map(|c| self.extras.inline(x).find(c).copied()).collect()
                    } else {
                        Vec::new()
                    };
                    let s = self.resolved.private_props_mut(id);
                    let before = if prop == SV_TX { s.tx } else { s.ty };
                    self.styles.apply_prop(s, prop, mode, v);
                    for c in corners {
                        self.styles.apply_prop(s, c.prop, c.mode, c.value);
                    }
                    let value = if prop == SV_TX { s.tx } else { s.ty };
                    let inherited = s.mask & INHERITED_BITS != 0 || s.mask2 & INHERITED_BITS2 != 0 || s.mask4 & INHERITED_BITS4 != 0;
                    if (prop == SV_TX || prop == SV_TY) && value != before && !self.in_hidden_tree(i) {
                        let k = usize::from(prop == SV_TY);
                        let mut b = self.nodes[i as usize].node_box;
                        b[k] = self.taffy.translate(i, k, value as f32).unwrap_or_else(|| b[k] + (value - before) as f32);
                        self.write_box(i, b);
                        self.mark_outside(i);
                    }
                    if inherited {
                        self.paint_subtree(i);
                    } else {
                        self.touch(i, D_PAINT);
                    }
                    return;
                }
            }
            let x = self.extra(i);
            self.extras.inline_mut(x).set(prop, mode, v);
        } else {
            if old.is_none() {
                return;
            }
            self.extras.inline_mut(x).remove(prop);
        }
        self.restyle(i);
    }
    pub(crate) fn in_hidden_tree(&self, mut i: u32) -> bool {
        while i != 0 {
            if self.cs(i).display as u32 == DISPLAY_NONE {
                return true;
            }
            i = self.link(0, i);
        }
        false
    }
    pub fn state_of(&self, i: u32) -> u32 {
        let n = &self.nodes[i as usize];
        n.state | if n.flags & F_HOVER != 0 { S_HOVER } else { 0 } | self.styles.env()
    }
    pub fn state_of2(&self, i: u32) -> u32 {
        let n = &self.nodes[i as usize];
        n.state2 | n.groups | n.peers | self.styles.env2()
    }
    fn own_changed(&mut self, i: u32) {
        self.restyle(i);
        if self.styles.group_count() == 0 {
            return;
        }
        let (groups, peers) = (self.cs(i).groups, self.cs(i).peers);
        if groups != 0 {
            self.push_groups(i);
        }
        if peers != 0 {
            self.push_peers(self.link(0, i));
        }
    }
    fn group_base(&self, i: u32) -> u32 {
        self.nodes[i as usize].groups
            | self.styles.group_out(
                0,
                self.cs(i).groups,
                self.state_of(i),
                self.nodes[i as usize].state2,
                self.nodes[i as usize].data_state,
            )
    }
    fn push_groups(&mut self, i: u32) {
        if self.styles.group_count() == 0 || self.kind_of(i) == K_TEXT {
            return;
        }
        let base = self.group_base(i);
        let mut c = self.link(1, i);
        while c != 0 {
            self.set_group_bits(c, base);
            c = self.link(3, c);
        }
    }
    fn set_group_bits(&mut self, c: u32, v: u32) {
        if self.kind_of(c) == K_TEXT || self.nodes[c as usize].groups == v {
            return;
        }
        self.nodes[c as usize].groups = v;
        self.restyle(c);
        self.push_groups(c);
    }
    fn push_peers(&mut self, p: u32) {
        if p == 0 || self.styles.group_count() == 0 || !self.styles.has_group_kind(1) {
            return;
        }
        let mut run = 0;
        let mut c = self.link(1, p);
        while c != 0 {
            if self.kind_of(c) != K_TEXT {
                if self.nodes[c as usize].peers != run {
                    self.nodes[c as usize].peers = run;
                    self.restyle(c);
                }
                run |= self.styles.group_out(
                    1,
                    self.cs(c).peers,
                    self.state_of(c),
                    self.nodes[c as usize].state2,
                    self.nodes[c as usize].data_state,
                );
            }
            c = self.link(3, c);
        }
    }
    fn set_own2(&mut self, i: u32, mask: u32, bits: u32) {
        let old = self.nodes[i as usize].state2;
        let v = (old & !mask) | (bits & mask);
        if v != old {
            self.nodes[i as usize].state2 = v;
            self.own_changed(i);
        }
    }
    fn refresh_focus_within(&mut self, mut i: u32) {
        while i != 0 {
            let mut on = self.nodes[i as usize].state & S_FOCUS != 0;
            let mut c = self.link(1, i);
            while c != 0 && !on {
                on = self.nodes[c as usize].state2 & H_FOCUS_WITHIN != 0;
                c = self.link(3, c);
            }
            if on == (self.nodes[i as usize].state2 & H_FOCUS_WITHIN != 0) {
                return;
            }
            self.set_own2(i, H_FOCUS_WITHIN, if on { H_FOCUS_WITHIN } else { 0 });
            i = self.link(0, i);
        }
    }
    fn restructure(&mut self, p: u32) {
        if p == 0 || self.styles.hi_used() & H_STRUCT == 0 {
            return;
        }
        self.set_own2(p, H_EMPTY, if self.link(1, p) == 0 { H_EMPTY } else { 0 });
        let mut last = self.link(2, p);
        while last != 0 && self.kind_of(last) == K_TEXT {
            last = self.link(4, last);
        }
        let mut k = 0;
        let mut c = self.link(1, p);
        while c != 0 {
            if self.kind_of(c) != K_TEXT {
                let mut b = if k & 1 == 0 { H_ODD } else { H_EVEN };
                if k == 0 {
                    b |= H_FIRST;
                }
                if c == last {
                    b |= H_LAST;
                }
                self.set_own2(c, H_FIRST | H_LAST | H_ODD | H_EVEN, b);
                k += 1;
            }
            c = self.link(3, c);
        }
    }
    pub fn set_state_bits(&mut self, h: i64, mask: u32, bits: u32) {
        let i = self.need(h);
        let old = self.nodes[i as usize].state;
        let m = mask & !S_HOVER;
        let v = (old & !m) | (bits & m);
        if v == old {
            return;
        }
        self.nodes[i as usize].state = v;
        self.own_changed(i);
        if (old ^ v) & S_FOCUS != 0 {
            self.refresh_focus_within(i);
        }
    }
    /// The node's `data-state` value id (plan S6.2 (b)): `data-[state=X]` records compare it by value, so the program's data-state
    /// values take no state-word bit; group-data-[state=X] / peer-data-[state=X] read it from the group / peer.
    pub fn set_data_state(&mut self, h: i64, id: u16) {
        let i = self.need(h);
        if self.nodes[i as usize].data_state == id {
            return;
        }
        self.nodes[i as usize].data_state = id;
        self.own_changed(i);
    }
    pub fn data_state(&self, h: i64) -> u16 {
        self.nodes[self.need(h) as usize].data_state
    }
    pub fn set_state2_bits(&mut self, h: i64, mask: u32, bits: u32) {
        let i = self.need(h);
        self.set_own2(i, mask & H_CHECKED, bits);
    }
    pub fn set_hover(&mut self, h: i64, on: bool) {
        let i = self.need(h);
        let f = self.flags_of(i);
        if (f & F_HOVER != 0) == on {
            return;
        }
        self.set_flags(i, if on { f | F_HOVER } else { f & !F_HOVER });
        self.own_changed(i);
    }
    /// Marks a `<Link>` (its default cursor).
    pub fn set_link_flag(&mut self, h: i64, on: bool) {
        let i = self.need(h);
        let f = self.flags_of(i);
        self.set_flags(i, if on { f | F_LINK } else { f & !F_LINK });
    }
    pub fn set_hit_mode(&mut self, h: i64, mode: i32) {
        let i = self.need(h);
        let f = self.flags_of(i) & !(F_PASS | F_INERT);
        let next = match mode {
            1 => f | F_PASS,
            2 => f | F_INERT,
            _ => f,
        };
        if next != self.flags_of(i) {
            self.set_flags(i, next);
            self.touch(i, D_BOX);
        }
    }
    /// An exiting node's phase ticket (0 revokes it); `pop` captures its layout box before restyling.
    pub(crate) fn set_exit_lease(&mut self, h: i64, ticket: u32, pop: bool) {
        let i = self.index(h);
        if ticket == 0 {
            self.exits.remove(&h);
        } else {
            let rect = pop.then(|| std::array::from_fn(|k| self.box_at(i, k as u32)));
            self.exits.insert(h, (ticket, rect));
        }
        self.exit_updates.insert(h, ticket);
        self.restyle(i);
        self.touch(i, D_BOX);
    }
    /// A scoped palette is a sparse style table for one generational element; None removes it.
    pub(crate) fn set_palette(&mut self, h: i64, palette: Option<Palette>) {
        match palette {
            Some(p) => { self.palettes.insert(h, p); }
            None => { self.palettes.remove(&h); }
        }
        self.restyle(self.index(h));
    }
    pub(crate) fn theme_color(&self, h: i64, slot: u8, dark: bool) -> u32 {
        let scoped = self.palettes.get(&h).and_then(|p| p.get(slot, dark)).map(|v| v as u32);
        scoped.unwrap_or_else(|| self.styles.token_color(slot, dark))
    }
    pub fn register_styles(&mut self, data: &[f64]) -> Result<(), &'static str> {
        self.styles.register(data)?;
        self.container_sizes.clear();
        self.invalidate_layout();
        self.resolved.flush_inputs();
        self.restyle_all();
        Ok(())
    }
    pub fn register_groups(&mut self, data: &[f64]) {
        self.styles.register_groups(data);
        for i in 1..self.nodes.len() as u32 {
            if !matches!(self.kind_of(i), K_FREE | K_MARKER) && self.link(0, i) == 0 {
                self.push_groups(i);
            }
        }
    }
    pub fn combine_styles(&mut self, ids: &[u32]) -> Result<u32, &'static str> {
        self.styles.combine(ids)
    }
    fn restyle_all(&mut self) {
        for i in 1..self.nodes.len() as u32 {
            if !matches!(self.kind_of(i), K_FREE | K_MARKER) {
                self.restyle(i);
            }
        }
    }
    pub fn set_dark(&mut self, on: bool) {
        if self.styles.set_env(S_DARK, if on { S_DARK } else { 0 }) {
            self.restyle_all();
        }
    }
    /// `window-inactive:` (plan S6.1): an environment bit like `dark:`, driven by the window's active state (WindowData.active).
    pub fn set_window_inactive(&mut self, on: bool) {
        if self.styles.set_env(S_WINDOW_INACTIVE, if on { S_WINDOW_INACTIVE } else { 0 }) {
            self.restyle_all();
        }
    }
    /// The theme's `focusRing` color (light, dark) for the default focus ring.
    pub fn set_focus_ring(&mut self, light: u32, dark: u32) {
        if self.styles.set_focus_ring(light, dark) {
            self.restyle_all();
        }
    }
    pub fn focus_ring(&self) -> u32 {
        self.styles.focus_ring()
    }
    pub fn set_reduced_motion(&mut self, on: bool) {
        if self
            .styles
            .set_env2(H_MOTION_REDUCE, if on { H_MOTION_REDUCE } else { 0 })
        {
            self.restyle_all();
        }
    }
    pub fn set_viewport(&mut self, w: f64) {
        if self.styles.set_env(S_SCREENS, self.styles.screen_bits(w)) {
            self.restyle_all();
        }
    }
    pub fn set_font_scale(&mut self, n: f64) {
        if self.styles.set_font_scale(n) {
            self.units_changed();
        }
    }
    pub fn set_screen_scale(&mut self, n: f64) {
        if self.styles.set_screen_scale(n) {
            self.units_changed();
        }
    }
    pub fn font_scale(&self) -> f64 {
        self.styles.font_scale()
    }
    pub fn screen_scale(&self) -> f64 {
        self.styles.screen_scale()
    }
    fn units_changed(&mut self) {
        self.resolved.flush_inputs();
        self.restyle_all();
        self.invalidate_layout();
    }
    pub(crate) fn avoidance(&self, i: u32) -> super::environment::Avoidance {
        self.extras.avoidance(self.nodes[i as usize].extras)
    }

    pub(crate) fn set_insets(&mut self, next: super::environment::Insets) {
        if self.styles.environment == next { return; }
        let old = std::mem::replace(&mut self.styles.environment, next);
        for i in 1..self.nodes.len() as u32 {
            if matches!(self.kind_of(i), K_FREE | K_MARKER | K_TEXT) { continue; }
            let s = self.cs(i);
            if [s.pad_t_mode, s.pad_r_mode, s.pad_b_mode, s.pad_l_mode].into_iter()
                .enumerate().any(|(edge, mode)| super::environment::EnvironmentLength::decode(edge, mode, 0.)
                    .is_some_and(|v| v.resolve(old) != v.resolve(next))) {
                self.mark_layout(i);
                self.touch(i, D_BOX | D_PAINT);
            }
        }
    }

    pub fn invalidate_layout(&mut self) {
        self.taffy.invalidate_all();
    }
    /// Every text is measured and drawn again, also where its box stays the same.
    pub(crate) fn fonts_changed(&mut self) {
        self.shape_cache = None;
        for i in 1..self.nodes.len() as u32 {
            if matches!(self.kind_of(i), K_TEXT | K_INPUT | K_TEXTAREA) { self.touch(i, D_TEXT); }
        }
        self.invalidate_layout();
    }
    pub fn viewport_changed(&mut self) {
        if !self.styles.vp_used() {
            return;
        }
        for i in 1..self.nodes.len() as u32 {
            if !matches!(self.kind_of(i), K_FREE | K_MARKER | K_TEXT)
                && self.cs(i).rel as u32 & REL_VP != 0
            {
                self.mark_layout(i);
            }
        }
    }
    pub fn set_measure(&mut self, hook: Option<Box<dyn TextMeasure>>) {
        self.measure_hook = hook;
        self.shape_cache = None;
        self.invalidate_layout();
    }
    /// Ascent and descent of the font `fk` at `fs`: the measuring backend's metrics (platform fonts), else
    /// the embedded face's (lith-sans / lith-mono).
    pub(crate) fn font_metrics(&mut self, fs: f64, fk: f64) -> [f64; 2] {
        let face = fk_face(fk);
        if let Some(m) = self.measure_hook.as_mut().and_then(|h| h.metrics(fs, face)) {
            return m;
        }
        let f = super::text::face_of(face);
        [crate::text_resources::face_ascent(f, fs), crate::text_resources::face_descent(f, fs)]
    }
    pub(super) fn measure_run(&mut self, t: &[u16], fs: f64, fk: f64) -> RunMeasure {
        let wt = fk_face(fk);
        let Some(hook) = &mut self.measure_hook else { return RunMeasure::Approximate };
        if let Some(shape) = hook.shared_shape(t, fs, wt) {
            return RunMeasure::Shared(shape);
        }
        if let Some((units, bits, face, prefix)) = &self.shape_cache {
            if *bits == fs.to_bits() && *face == wt && units == t {
                return RunMeasure::Custom(prefix.clone());
            }
        }
        if let Some(prefix) = hook.shape(t, fs, wt) {
            assert_eq!(prefix.len(), t.len() + 1, "lapis: bad shaper prefix length");
            return RunMeasure::Custom(prefix.into());
        }
        RunMeasure::Scalar
    }
    pub fn run_width(&mut self, t: &[u16], a: u32, b: u32, fs: f64, fk: f64) -> f64 {
        let run = self.measure_run(t, fs, fk);
        if let RunMeasure::Custom(prefix) = &run {
            if !self.shape_cache.as_ref().is_some_and(|e| Arc::ptr_eq(&e.3, prefix)) {
                self.shape_cache = Some((t.to_vec(), fs.to_bits(), fk_face(fk), prefix.clone()));
            }
        }
        run.width(self, t, a, b, fs, fk)
    }
    pub fn keep_pads(&mut self, i: u32, pd: &[f32]) {
        if self.relative_pads.is_empty() {
            self.relative_pads.resize(self.nodes.len(), [0.0; 4]);
        }
        if matches!(self.kind_of(i), K_PATH | K_SVG) && self.relative_pads[i as usize] != pd {
            self.touch(i, D_PAINT);
        }
        self.relative_pads[i as usize].copy_from_slice(pd);
    }
    pub fn pad_at(&self, i: u32, k: u32) -> f64 {
        let s = self.cs(i);
        if s.rel as u32 & REL_PAD != 0 {
            self.relative_pads.get(i as usize).map_or(0.0, |p| p[k as usize] as f64)
        } else {
            [s.pad_t, s.pad_r, s.pad_b, s.pad_l][k as usize]
        }
    }
    /// The node's base style id (`set_style`), for layout reports.
    pub(crate) fn style_base(&self, i: u32) -> u32 {
        u32::from(self.nodes[i as usize].base)
    }
    /// The font triple of font id `id` (`font_id`).
    pub(crate) fn font_at(&self, id: u32) -> [f64; 3] {
        self.fonts[id as usize]
    }
    /// The font id stored on slot `i` (the font inherited from its parent; `font_key` reads it).
    pub(crate) fn font_of(&self, i: u32) -> u32 {
        self.nodes[i as usize].font
    }
    pub(crate) fn set_font_of(&mut self, i: u32, id: u32) {
        self.nodes[i as usize].font = id;
    }
    pub(crate) fn font_id(&mut self, font: [f64; 3]) -> u32 {
        let free_fonts = &mut self.free_fonts;
        let fonts = &mut self.fonts;
        *self.font_ids.entry(font.map(f64::to_bits)).or_insert_with(|| {
            if let Some(id) = free_fonts.pop() {
                fonts[id as usize] = font;
                id
            } else {
                let index = fonts.len() as u32;
                fonts.push(font);
                index
            }
        })
    }
    #[cfg(test)]
    pub(crate) fn interned_font_count(&self) -> usize {
        self.font_ids.len()
    }
    pub(crate) fn gc_fonts_if_needed(&mut self) {
        if self.font_ids.len() < self.font_gc_threshold {
            return;
        }
        let mut live = vec![false; self.fonts.len()];
        live[0] = true;
        for i in 1..self.nodes.len() {
            if self.kinds[i] != K_FREE as u8 {
                if let Some(slot) = live.get_mut(self.nodes[i].font as usize) {
                    *slot = true;
                }
            }
        }
        self.taffy.mark_live_fonts(&mut live);
        for pl in self.paras.values() {
            for b in &pl.boxes {
                if let Some(slot) = live.get_mut(b.fid as usize) { *slot = true; }
                if let Some(slot) = live.get_mut(b.inh as usize) { *slot = true; }
            }
        }
        self.font_ids.retain(|_, &mut id| live.get(id as usize).copied().unwrap_or(false));
        while self.fonts.len() > 1 && !live[self.fonts.len() - 1] {
            self.fonts.pop();
        }
        self.free_fonts.clear();
        for id in (1..self.fonts.len() as u32).rev() {
            if !live[id as usize] {
                self.fonts[id as usize] = [0.0; 3];
                self.free_fonts.push(id);
            }
        }
        self.font_gc_threshold = (self.font_ids.len() * 2).max(256);
    }
    pub fn zero_box(&mut self, i: u32) {
        self.write_box(i, [0.0; 4]);
        self.nodes[i as usize].extent = [0.0; 2];
    }
    pub(crate) fn text_at(&self, i: u32) -> Arc<[u16]> {
        self.texts[&i].clone()
    }
    /// Inline text: adjacent text nodes under one parent form one run as in CSS (consecutive text in a flex container is one anonymous flex item),
    /// collapsing white space and breaking lines together. The head (previous sibling is not text) takes part in layout for the run; followers do not,
    /// get the head's box after the parent is laid out (`sync_inline`), and each draws only its own part at frame output (`inline_slice`).
    pub(crate) fn inline_head(&self, mut i: u32) -> u32 {
        loop {
            let p = self.link(4, i);
            if p == 0 || self.kind_of(p) != K_TEXT {
                return i;
            }
            i = p;
        }
    }
    /// Text node i follows another text node: its box equals the head's and it is not laid out alone
    pub(crate) fn inline_follower(&self, i: u32) -> bool {
        let p = self.link(4, i);
        self.kind_of(i) == K_TEXT && p != 0 && self.kind_of(p) == K_TEXT
    }
    /// Source text of the run containing i (its own text, not copied, when it is the only node)
    pub(crate) fn inline_text(&self, i: u32) -> Arc<[u16]> {
        let head = self.inline_head(i);
        let next = self.link(3, head);
        if next == 0 || self.kind_of(next) != K_TEXT {
            return self.text_at(head);
        }
        let mut v = Vec::new();
        let mut c = head;
        while c != 0 && self.kind_of(c) == K_TEXT {
            v.extend_from_slice(&self.texts[&c]);
            c = self.link(3, c);
        }
        v.into()
    }
    /// Display text of an inline run (white space collapsed) and [a, b) of text node i in it
    pub(crate) fn inline_slice(&self, i: u32, fk: f64) -> (Vec<u16>, u32, u32) {
        let head = self.inline_head(i);
        let mut raw: Vec<u16> = Vec::new();
        let mut marks = [0u32; 2];
        let mut c = head;
        while c != 0 && self.kind_of(c) == K_TEXT {
            if c == i {
                marks[0] = raw.len() as u32;
            }
            raw.extend_from_slice(&self.texts[&c]);
            if c == i {
                marks[1] = raw.len() as u32;
            }
            c = self.link(3, c);
        }
        let units = display_text_marks(&raw, fk, &mut marks).into_owned();
        (units, marks[0], marks[1])
    }
    /// The run containing i must be laid out again and every node repainted (text changed, or a sibling insert / remove split / merged the run).
    /// With `always` false a single-node run is left alone (the caller marks it dirty itself).
    pub(crate) fn dirty_inline(&mut self, i: u32, always: bool) {
        if i == 0 || self.kind_of(i) != K_TEXT {
            return;
        }
        let head = self.inline_head(i);
        let next = self.link(3, head);
        if !always && (next == 0 || self.kind_of(next) != K_TEXT) {
            return;
        }
        let mut c = head;
        while c != 0 && self.kind_of(c) == K_TEXT {
            self.mark_layout(c);
            self.touch(c, D_TEXT);
            c = self.link(3, c);
        }
    }
}

impl Ui {
    pub fn add_calc(&mut self, px: f64, pct: f64, vw: f64, vh: f64, rem: f64) -> u32 {
        self.styles.add_calc(px, pct, vw, vh, rem)
    }
    pub fn is_dark(&self) -> bool {
        self.styles.env() & S_DARK != 0
    }
}

#[cfg(test)]
#[path = "tree_tests.rs"]
pub(crate) mod tests;

impl Ui {
    pub fn style_field(&self, h: i64, k: u32) -> f64 {
        // The first computed field after the serialized columns reports whether a
        // static exit is possible. Resolve overlays here, where the style IDs live.
        if k == STYLE_FIELDS {
            let node = &self.nodes[self.need(h) as usize];
            let ending = std::iter::once(node.base).chain(node.overlays)
                .any(|id| self.styles.records(id as u32).iter().any(|r| r.cond.phase == 2));
            return if ending { 1. } else { 0. };
        }
        // `visibility` is inherited: the field is what applies to the node.
        if k == 128 {
            return self.invisible_at(self.need(h)) as u32 as f64;
        }
        self.style(h).field_at(k)
    }
}

#[cfg(feature = "inspect")]
impl Ui {
    /// The node's own inline style values (inspect shard only).
    pub(crate) fn inspect_inline(&self, h: i64) -> Vec<InlineItem> {
        let x = self.nodes[self.need(h) as usize].extras;
        if x == 0 { Vec::new() } else { self.extras.inline(x).items().to_vec() }
    }
    /// The record of the node's base (class) style before units resolve (inspect shard only).
    pub(crate) fn inspect_base(&self, h: i64) -> Option<(u16, &StyleProps)> {
        let base = self.nodes[self.need(h) as usize].base;
        if base == 0 { None } else { self.styles.inspect_base(base).map(|style| (base, style)) }
    }
}

pub(super) enum RunMeasure {
    Approximate,
    Scalar,
    Shared(Arc<super::platform_text::Shape>),
    Custom(Arc<[f64]>),
}
impl RunMeasure {
    pub(super) fn width(&self, ui: &mut Ui, t: &[u16], a: u32, b: u32, fs: f64, fk: f64) -> f64 {
        let span = &t[a as usize..b as usize];
        let ls = fk_tracking(fk) * fs;
        let spacing = if ls != 0.0 { ls * code_points(span) as f64 } else { 0.0 };
        let width = match self {
            Self::Shared(s) => s.prefix[b as usize] - s.prefix[a as usize],
            Self::Custom(p) => p[b as usize] - p[a as usize],
            Self::Approximate => (b - a) as f64 * fs * 0.6,
            Self::Scalar => {
                let hook = ui.measure_hook.as_mut().unwrap();
                span.iter().fold(0.0, |w, &c| w + hook.advance(c as u32, fs, fk_face(fk)))
            }
        };
        width + spacing
    }
}
