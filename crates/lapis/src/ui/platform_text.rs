//! Shared platform shaping for tree measurement and producer glyph production. Cache
//! keys contain the UTF-16 contents, never addresses of managed strings.
use super::{
    scene::{group_id, Command},
    tree::{TextMeasure, Ui},
};
use crate::wire::{TextGlyph, TextRunRec};
use std::{cell::RefCell, rc::Rc, sync::Arc};
pub const NO_GLYPH: u32 = u32::MAX;
pub struct Shaped {
    pub width: f64,
    pub advances: Vec<f32>,
    pub glyphs: Vec<u32>,
    pub faces: Vec<u32>,
}
pub trait Backend {
    /// weight is a face key: weight (low 12 bits) | ITALIC_FACE | font-variant-numeric << NUMERIC_FACE_SHIFT | MONO_FACE
    fn font(&mut self, weight: u32) -> u32;
    fn shape(&mut self, font: u32, size: f64, units: &[u16]) -> Shaped;
    fn metrics(&mut self, font: u32, size: f64) -> Option<[f64; 3]>;
}
pub struct Shape {
    pub units: Vec<u16>,
    pub prefix: Vec<f64>,
    pub glyphs: Vec<u32>,
    pub faces: Vec<u32>,
    pub width: f64,
    /// In cells: how far each glyph stands from where its character begins. Empty without a grid.
    offsets: Vec<f32>,
}
/// Center each grapheme in the width of `cells` digits, even when its glyphs come from a fallback font.
fn into_cells(raw: &mut Shaped, units: &[u16], cell: f64, cells: u32) -> Vec<f32> {
    let room = cell * cells as f64;
    let mut offsets = vec![0.0; units.len()];
    for pair in lapis_edit::seg::grapheme_boundaries(units).windows(2) {
        let (a, b) = (pair[0] as usize, pair[1] as usize);
        if a == b || units[a] < 32 { continue; }
        let natural = raw.advances[a..b].iter().map(|v| *v as f64).sum::<f64>();
        if natural > 0.0 && (units[a] >= 128 || natural < cell * 1.5) {
            // Not for a ligature, which has all of its width at its first character and is as wide as its cells already.
            offsets[a..b].fill(((room - natural) / 2.0) as f32);
        }
        // Marks keep their places in the character.
        let mut pen = 0.0;
        for k in a..b {
            offsets[k] += pen - if k > a { room as f32 } else { 0.0 };
            pen += raw.advances[k];
            raw.advances[k] = if k == a { room as f32 } else { 0.0 };
        }
    }
    raw.width = raw.advances.iter().map(|v| *v as f64).sum();
    offsets
}
struct Entry {
    used: u64,
    bytes: usize,
    size: f64,
    weight: u32,
    shape: Arc<Shape>,
}
struct Cache {
    backend: Box<dyn Backend>,
    slots: Vec<Vec<Entry>>,
    /// Shapes too long for a slot, the one used last at the end: laying a long text out asks for the same one again for
    /// each of its lines. All together at most `LONG_BYTES`; one that is larger is kept alone. `begin_layout` drops those
    /// nothing has asked for since the layout before; with no layout, as in a window at rest, they stay.
    long: Vec<Entry>,
    /// The clock at the last layout.
    laid: u64,
    clock: u64,
    /// Normalized face key (weight rounded to 100) → backend font id
    fonts: std::collections::HashMap<u32, u32>,
    metrics: Option<(f64, u32, f64, f64)>,
    /// What tells that the fonts have changed (crate::font_assets::epoch), and what it said when the cached faces and shapes were made.
    fonts_epoch: fn() -> u64,
    epoch: u64,
}
impl Cache {
    /// A family was (re)defined since: every cached face and shape may be stale.
    fn sync_epoch(&mut self) {
        let now = (self.fonts_epoch)();
        if now != self.epoch {
            self.epoch = now;
            self.slots.iter_mut().for_each(Vec::clear);
            self.long.clear();
            self.fonts.clear();
            self.metrics = None;
        }
    }
}
#[cfg(test)]
thread_local!(static OWN_EPOCH: std::cell::Cell<u64> = const { std::cell::Cell::new(0) });
#[derive(Clone)]
pub struct SharedText(Rc<RefCell<Cache>>);
impl SharedText {
    pub fn new(backend: impl Backend + 'static) -> Self {
        Self::with_epoch(backend, crate::font_assets::epoch)
    }
    /// Fonts of its own, not those that the other tests of the process define: for tests that count shapes.
    #[cfg(test)]
    pub(crate) fn alone(backend: impl Backend + 'static) -> Self {
        Self::with_epoch(backend, || OWN_EPOCH.get())
    }
    fn with_epoch(backend: impl Backend + 'static, fonts_epoch: fn() -> u64) -> Self {
        Self(Rc::new(RefCell::new(Cache {
            backend: Box::new(backend),
            slots: (0..1024).map(|_| Vec::new()).collect(),
            long: Vec::new(),
            laid: 0,
            clock: 0,
            fonts: Default::default(),
            metrics: None,
            fonts_epoch,
            epoch: fonts_epoch(),
        })))
    }
    pub fn shape(&self, units: &[u16], size: f64, weight: u32) -> Arc<Shape> {
        let mut cache = self.0.borrow_mut();
        cache.sync_epoch();
        let mut hash = 2166136261u32;
        for &u in units {
            hash = (hash ^ u as u32).wrapping_mul(16777619);
        }
        hash = (hash ^ weight).wrapping_mul(16777619);
        hash = (hash ^ ((size * 64.0) as i64 as u32)).wrapping_mul(16777619);
        cache.clock += 1;
        let used = cache.clock;
        let bucket = &mut cache.slots[hash as usize % 1024];
        if let Some(e) = bucket.iter_mut().find(|e| e.size == size && e.weight == weight && e.shape.units == units) {
            e.used = used;
            return e.shape.clone();
        }
        if let Some(i) = cache.long.iter().rposition(|e| e.size == size && e.weight == weight && e.shape.units == units) {
            let last = cache.long.len() - 1;
            cache.long[i..].rotate_left(1);
            cache.long[last].used = used;
            return cache.long[last].shape.clone();
        }
        let font = cache.font(weight);
        let mut raw = cache.backend.shape(font, size, units);
        assert_eq!(raw.advances.len(), units.len());
        assert_eq!(raw.glyphs.len(), units.len());
        assert_eq!(raw.faces.len(), units.len());
        let cells = super::tree::face_cells(weight);
        let digit = if cells == 0 || raw.width < 0.0 { 0.0 } else { cache.backend.shape(font, size, &[48]).width };
        let offsets = if digit > 0.0 { into_cells(&mut raw, units, digit, cells) } else { Vec::new() };
        let mut prefix = Vec::with_capacity(units.len() + 1);
        prefix.push(0.0);
        let mut pen = 0.0;
        for advance in &raw.advances {
            if raw.width >= 0.0 {
                pen += *advance as f64;
            }
            prefix.push(pen);
        }
        if raw.width < 0.0 {
            raw.glyphs.fill(NO_GLYPH);
        }
        let shape = Arc::new(Shape {
            units: units.to_vec(),
            prefix,
            glyphs: raw.glyphs,
            faces: raw.faces,
            width: if raw.width < 0.0 { 0.0 } else { raw.width },
            offsets,
        });
        // Four-way set associative LRU. Bound each set's payload independently
        // so eviction never scans the cache or evicts unrelated hot faces.
        const SET_BYTES: usize = 32 * 1024;
        const LONG_BYTES: usize = 8 * 1024 * 1024;
        let bytes = shape.units.capacity() * 2 + shape.prefix.capacity() * 8
            + (shape.glyphs.capacity() + shape.faces.capacity() + shape.offsets.capacity()) * 4;
        if bytes <= SET_BYTES {
            let bucket = &mut cache.slots[hash as usize % 1024];
            while bucket.len() >= 4 || bytes + bucket.iter().map(|e| e.bytes).sum::<usize>() > SET_BYTES {
                let (index, _) = bucket.iter().enumerate().min_by_key(|(_, e)| e.used).unwrap();
                bucket.swap_remove(index);
            }
            bucket.push(Entry { used, bytes, size, weight, shape: shape.clone() });
        } else {
            while !cache.long.is_empty() && bytes + cache.long.iter().map(|e| e.bytes).sum::<usize>() > LONG_BYTES {
                cache.long.remove(0);
            }
            cache.long.push(Entry { used, bytes, size, weight, shape: shape.clone() });
        }
        shape
    }
    pub fn baseline(&self, size: f64, line_height: f64, weight: u32) -> f64 {
        let [a, d] = self.metrics(size, weight);
        (line_height - (a + d)) / 2.0 + a
    }
    /// Ascent and descent of the face (cached: the last face and size).
    pub fn metrics(&self, size: f64, weight: u32) -> [f64; 2] {
        let mut c = self.0.borrow_mut();
        c.sync_epoch();
        if !c
            .metrics
            .is_some_and(|(fs, wt, _, _)| fs == size && wt == weight)
        {
            let font = c.font(weight);
            let m = c.backend.metrics(font, size).unwrap_or([
                crate::text_resources::ascent(size),
                crate::text_resources::descent(size),
                0.0,
            ]);
            c.metrics = Some((size, weight, m[0], m[1]));
        }
        let (_, _, a, d) = c.metrics.unwrap();
        [a, d]
    }
}
impl Cache {
    /// weight is a face key: weight | ITALIC_FACE | font-variant-numeric << NUMERIC_FACE_SHIFT | family id << FAMILY_FACE_SHIFT.
    /// Weight is rounded to 100.
    fn font(&mut self, weight: u32) -> u32 {
        let italic = weight & super::tree::ITALIC_FACE;
        let family = super::tree::face_family(weight) << super::tree::FAMILY_FACE_SHIFT;
        let numeric = if super::tree::face_cells(weight) > 0 { 0 } else { weight >> super::tree::NUMERIC_FACE_SHIFT & 7 };
        let w = (((weight & 4095) + 50) / 100).clamp(1, 9);
        let k = (w * 100) | italic | (numeric << super::tree::NUMERIC_FACE_SHIFT) | family;
        if let Some(&f) = self.fonts.get(&k) {
            return f;
        }
        let f = self.backend.font(k);
        // 0 (failure) is not cached: ask again next time.
        if f != 0 {
            self.fonts.insert(k, f);
        }
        f
    }
}
impl TextMeasure for SharedText {
    fn advance(&mut self, code: u32, size: f64, weight: u32) -> f64 {
        SharedText::shape(self, &[code as u16], size, weight).prefix[1]
    }
    fn shape(&mut self, units: &[u16], size: f64, weight: u32) -> Option<Vec<f64>> {
        Some(SharedText::shape(self, units, size, weight).prefix.clone())
    }
    fn shared_shape(&mut self, units: &[u16], size: f64, weight: u32) -> Option<Arc<Shape>> {
        Some(SharedText::shape(self, units, size, weight))
    }
    fn metrics(&mut self, size: f64, weight: u32) -> Option<[f64; 2]> {
        Some(SharedText::metrics(self, size, weight))
    }
    fn begin_layout(&mut self) {
        let mut cache = self.0.borrow_mut();
        let now = cache.clock;
        let before = std::mem::replace(&mut cache.laid, now);
        cache.long.retain(|e| e.used > before);
    }
}
/// Glyphs [a, b), x from offset; letter-spacing ls is added after each code point.
pub(crate) fn write(out: &mut Vec<TextGlyph>, s: &Shape, a: usize, b: usize, y: f32, offset: f64, ls: f64) {
    let start = s.prefix[a];
    let mut spaced = 0.0;
    for k in a..b {
        if k > a && ls != 0.0 && !(0xdc00..=0xdfff).contains(&s.units[k]) {
            spaced += ls;
        }
        if s.glyphs[k] != NO_GLYPH {
            out.push(TextGlyph {
                face: s.faces[k],
                glyph: s.glyphs[k],
                x: (offset + s.prefix[k] - start + spaced) as f32 + s.offsets.get(k).copied().unwrap_or(0.0),
                y,
            });
        }
    }
}
pub fn emit(
    text: &SharedText,
    ui: &mut Ui,
    h: i64,
    first: bool,
) -> Vec<Command> {
    let id = group_id(h as u32);
    let i = ui.need(h);
    let [fs, lh, fk] = ui.font_key(h);
    // An inline run: the whole run is shaped together and this node draws only [a, b).
    let (units, a, b) = ui.inline_slice(i, fk);
    let (a, b) = (a as usize, b as usize);
    // Face key: weight | ITALIC_FACE (italic uses the system font's italic face)
    let wt = super::tree::fk_face(fk);
    let ls = super::tree::fk_tracking(fk) * fs;
    let decor = super::tree::fk_decor(fk) * crate::wire::GLYPH_UNDERLINE;
    let shape = text.shape(&units, fs, wt);
    let base = text.baseline(fs, lh, wt);
    let (color, motion, delay) = super::text::text_paint(ui, i, first);
    let mut glyphs = vec![];
    let dots = std::cell::LazyCell::new(|| text.shape(&[46, 46, 46], fs, wt));
    super::text::position_lines(ui, i, &units, a..b, [fs, lh, fk], base, decor != 0,
        |s, e| shape.prefix[e] - shape.prefix[s] + ls * super::tree::code_points(&units[s..e]) as f64,
        || dots.width + 3.0 * ls, |k| shape.glyphs[k] == NO_GLYPH,
        |line| {
            let y = line.y;
            if line.start < line.end { write(&mut glyphs, &shape, line.start, line.end, y, line.x, ls); }
            if let Some(x) = line.dots { write(&mut glyphs, &dots, 0, 3, y, x, ls); }
            if let Some(x) = line.decoration_end {
                glyphs.push(TextGlyph { face: crate::wire::GLYPH_LINE_END, glyph: 0, x, y });
            }
        });
    let mut out = vec![];
    if delay > 0.0 {
        out.push(Command::Delay { id, ms: delay });
    }
    out.push(Command::TextRun(
        TextRunRec {
            id,
            color,
            size: fs as f32,
            flags: decor,
            count: glyphs.len() as u32,
            motion: motion.unwrap_or_default(),
        },
        glyphs,
    ));
    out
}
/// Platform text backend (crate::systext: CoreText by default on macOS / iOS, or the pure-Rust harfrust backend with feature text-harfrust)
#[cfg(lapis_text)]
pub struct SystemFonts;
#[cfg(lapis_text)]
impl Backend for SystemFonts {
    fn font(&mut self, weight: u32) -> u32 {
        let family = super::tree::face_family(weight);
        let (w, italic, numeric) = (weight & 4095, weight & super::tree::ITALIC_FACE != 0, weight >> super::tree::NUMERIC_FACE_SHIFT & 7);
        // App fonts (the theme declares fonts for this family id); system font when none or unreadable.
        if let Some(f) = crate::font_assets::font(family, w, italic, numeric) {
            return f;
        }
        // Monospace: the system monospace UI font (both backends treat "ui-monospace" as that); likewise families declared as monospace fallback in the theme.
        let mono = family == super::tree::FAMILY_MONO || crate::font_assets::is_mono(family);
        crate::systext::font(if mono { "ui-monospace" } else { "" }, w, italic, numeric)
    }
    fn shape(&mut self, font: u32, size: f64, units: &[u16]) -> Shaped {
        let s = crate::systext::shape_units(font, size, units);
        Shaped {
            width: s.width,
            advances: s.adv,
            glyphs: s.glyph,
            faces: s.face,
        }
    }
    fn metrics(&mut self, font: u32, size: f64) -> Option<[f64; 3]> {
        crate::systext::metrics(font, size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct Counting(Rc<Cell<u32>>);
    impl Backend for Counting {
        fn font(&mut self, weight: u32) -> u32 { weight.max(1) }
        fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
            self.0.set(self.0.get() + 1);
            Shaped { width: units.len() as f64, advances: vec![1.0; units.len()], glyphs: vec![1; units.len()], faces: vec![1; units.len()] }
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> { None }
    }

    /// A font where digits are 8 wide, `中` 13, `→` 11, `─` 6 and a mark 0.
    struct Uneven;
    impl Backend for Uneven {
        fn font(&mut self, _: u32) -> u32 { 1 }
        fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
            let advances: Vec<f32> = units.iter().map(|u| match u { 0x4e2d => 13.0, 0x2192 => 11.0, 0x2500 => 6.0, 0x301 => 0.0, _ => 8.0 }).collect();
            Shaped { width: advances.iter().sum::<f32>() as f64, advances, glyphs: units.iter().map(|u| *u as u32).collect(), faces: vec![7; units.len()] }
        }
        fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> { None }
    }
    #[test]
    fn in_cells_each_character_takes_whole_ones() {
        let text = SharedText::alone(Uneven);
        let glyphs = |s: &str, cells: u32| {
            let units: Vec<u16> = s.encode_utf16().collect();
            let shape = text.shape(&units, 13.0, 400 | (5 + cells) << crate::ui::tree::NUMERIC_FACE_SHIFT);
            let mut out = vec![];
            write(&mut out, &shape, 0, units.len(), 14.0, 0.0, 0.0);
            (shape.width, out.iter().map(|g| (g.face, g.glyph, g.x, g.y)).collect::<Vec<_>>())
        };
        assert_eq!(glyphs("a→b", 1), (24.0, vec![(7, 97, 0.0, 14.0), (7, 0x2192, 6.5, 14.0), (7, 98, 16.0, 14.0)]));
        assert_eq!(glyphs("中中", 2), (32.0, vec![(7, 0x4e2d, 1.5, 14.0), (7, 0x4e2d, 17.5, 14.0)]));
        assert_eq!(glyphs("e\u{301}x", 1), (16.0, vec![(7, 101, 0.0, 14.0), (7, 0x301, 8.0, 14.0), (7, 120, 8.0, 14.0)]));
        assert_eq!(glyphs("x─", 1), (16.0, vec![(7, 120, 0.0, 14.0), (7, 0x2500, 9.0, 14.0)]));
    }

    /// The shape of a text of some 1,800 characters and more is too long for a slot. Its layout and its caret geometry ask
    /// for it again for each line or character: it must be made once. A paragraph of its own (`rich`), as an editor's code
    /// block, is laid out by another path.
    #[test]
    fn a_long_text_is_shaped_a_few_times() {
        use crate::ui::{inline::K_TEXT_EL, tree::Ui};
        let calls = Rc::new(Cell::new(0));
        for rich in [false, true] {
            for (value, width) in [("x".repeat(5000), 1e6), ("ab ".repeat(2000), 300.0), ("let x = 1\n".repeat(400), 1e6)] {
                let mut ui = Ui::default();
                ui.set_measure(Some(Box::new(SharedText::alone(Counting(calls.clone())))));
                let root = ui.create_element(if rich { K_TEXT_EL as i32 } else { 1 });
                let text = ui.create_text(value.encode_utf16().collect::<Vec<_>>());
                ui.insert(root, text, 0);
                if rich {
                    let bold = ui.create_element(K_TEXT_EL as i32);
                    ui.insert(root, bold, 0);
                    let more = ui.create_text(vec![98]);
                    ui.insert(bold, more, 0);
                }
                calls.set(0);
                ui.layout(root, width, 400.0);
                let (geometry, _) = ui.text_geometry(text).unwrap();
                let lines = geometry.paragraphs.iter().map(|p| p.lines.len() as u32).sum::<u32>();
                // a line of its own text each, and the whole
                assert!(calls.get() <= lines + 4, "rich {rich}: {} shapes for {lines} lines", calls.get());
            }
        }
    }
    /// Even a shape that is kept costs a reading of its text to find: painting a code block may not do that for each line.
    #[test]
    fn a_long_text_is_looked_up_once_to_paint_its_lines() {
        use crate::ui::{inline::K_TEXT_EL, tree::Ui};
        let shapes = SharedText::new(Counting(Rc::default()));
        let mut ui = Ui::default();
        ui.set_measure(Some(Box::new(shapes.clone())));
        let root = ui.create_element(K_TEXT_EL as i32);
        let text = ui.create_text("let x = 1\n".repeat(400).encode_utf16().collect::<Vec<_>>());
        ui.insert(root, text, 0);
        let bold = ui.create_element(K_TEXT_EL as i32);
        ui.insert(root, bold, 0);
        let more = ui.create_text(vec![98]);
        ui.insert(bold, more, 0);
        ui.layout(root, 20.0, 400.0);
        let (geometry, _) = ui.text_geometry(text).unwrap();
        let lines = geometry.paragraphs.iter().map(|p| p.lines.len()).sum::<usize>();
        assert!(lines >= 200, "{lines} lines");
        let before = shapes.0.borrow().clock;
        let out = crate::ui::inline::paint::emit_text_platform(&shapes, &mut ui, text, true).unwrap();
        let count = out.iter().find_map(|c| match c { Command::TextRun(r, _) => Some(r.count), _ => None });
        assert!(count.unwrap() >= 7 * 400);
        let looked = shapes.0.borrow().clock - before;
        assert!(looked <= 2, "{looked} times for {lines} lines");
    }
    #[test]
    fn long_shapes_take_turns_and_go_when_unused() {
        let calls = Rc::new(Cell::new(0));
        let mut text = SharedText::alone(Counting(calls.clone()));
        // two large code blocks and three long paragraphs, asked for in turn
        let texts = [30_000, 20_000, 3000, 4000, 5000].map(|n| vec![n as u16; n]);
        // Another test defines a font meanwhile.
        text.shape(&texts[4], 16.0, 400);
        std::thread::spawn(|| crate::font_assets::define(63, crate::font_assets::Family { faces: Vec::new(), mono: false })).join().unwrap();
        text.shape(&texts[4], 16.0, 400);
        assert_eq!(calls.get(), 1, "shaped again for a font of another test");
        for _ in 0..3 {
            for t in &texts { text.shape(t, 16.0, 400); }
        }
        assert_eq!(calls.get(), 5);
        // what is used stays when the room runs out, what is not goes first
        for n in 0..3 {
            text.shape(&vec![n; 200_000], 16.0, 400);
            text.shape(&texts[0], 16.0, 400);
        }
        assert_eq!(calls.get(), 8);
        text.shape(&texts[1], 16.0, 400);
        assert_eq!(calls.get(), 9);
        // larger than the room: alone, and not made twice in a row
        let huge = vec![9; 1 << 20];
        text.shape(&huge, 16.0, 400);
        text.shape(&huge, 16.0, 400);
        assert_eq!((calls.get(), text.0.borrow().long.len()), (10, 1));
        text.begin_layout();
        text.shape(&huge, 16.0, 400);
        text.begin_layout();
        assert_eq!((calls.get(), text.0.borrow().long.len()), (10, 1), "in use");
        text.begin_layout();
        assert_eq!(text.0.borrow().long.len(), 0);
    }

    /// LH-37: the system's language changes while the window is open. The glyphs come from another font and are as wide.
    #[test]
    fn text_on_the_screen_is_drawn_again_when_the_fonts_change() {
        use crate::ui::{producer::Producer, tree::Ui};
        struct Language(Rc<Cell<u32>>);
        impl Backend for Language {
            fn font(&mut self, _: u32) -> u32 { 1 }
            fn shape(&mut self, _: u32, _: f64, units: &[u16]) -> Shaped {
                let n = units.len();
                Shaped { width: n as f64, advances: vec![1.0; n], glyphs: vec![1; n], faces: vec![self.0.get(); n] }
            }
            fn metrics(&mut self, _: u32, _: f64) -> Option<[f64; 3]> { None }
        }
        let face = Rc::new(Cell::new(1));
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let field = ui.create_element(7);
        ui.insert(root, field, 0);
        let texts = [(root, "直"), (field, "骨")].map(|(parent, s)| {
            let text = ui.create_text(s.encode_utf16().collect::<Vec<_>>());
            ui.insert(parent, text, 0);
            text
        });
        let mut producer = Producer::new(root);
        producer.set_platform_text(&mut ui, SharedText::alone(Language(face.clone())));
        let mut frame = |ui: &mut Ui| {
            ui.layout(root, 200.0, 200.0);
            let mut faces: Vec<_> = producer.generate(ui).commands.iter().filter_map(|c| match c {
                Command::TextRun(run, glyphs) => Some((run.id, glyphs[0].face)),
                _ => None,
            }).collect();
            faces.sort();
            faces
        };
        let ids = texts.map(|t| group_id(t as u32));
        assert_eq!(frame(&mut ui), ids.map(|id| (id, 1)));
        assert_eq!(frame(&mut ui), [], "nothing changed");
        face.set(2);
        OWN_EPOCH.set(1);
        ui.fonts_changed();
        assert_eq!(frame(&mut ui), ids.map(|id| (id, 2)));
        assert_eq!(frame(&mut ui), []);
    }

    /// (Re)defining a font family can change every shape, so the cache drops what it shaped before.
    #[test]
    fn a_font_registry_change_invalidates_cached_shapes() {
        let calls = Rc::new(Cell::new(0));
        let text = SharedText::alone(Counting(calls.clone()));
        let units: Vec<u16> = "abc".encode_utf16().collect();
        text.shape(&units, 16.0, 400);
        text.shape(&units, 16.0, 400);
        assert_eq!(calls.get(), 1, "a repeated shape is cached");
        OWN_EPOCH.set(1);
        text.shape(&units, 16.0, 400);
        assert_eq!(calls.get(), 2, "the family table changed: shaped again");
        let before = crate::font_assets::epoch();
        crate::font_assets::define(63, crate::font_assets::Family { faces: Vec::new(), mono: false });
        assert!(crate::font_assets::epoch() > before);
    }
}
