//! LEDE batches own their bytes. Only offsets in document text use UTF-16.
use super::protocol::*;
use lapis_edit::{protocol::{DeltaBatch, RewriteStatus}, rich::{Intent, Point, SurfaceBatch, SurfaceSelection}};
use lith_core::sab::BytePool;
use std::ops::Range;

fn span(range: Option<Range<u32>>) -> (u32, u32) {
    range.map_or((u32::MAX, u32::MAX), |r| (r.start, r.end))
}

fn push(pool: &mut BytePool, value: &str) -> u32 {
    let i = pool.len();
    pool.push(value.as_bytes());
    i as u32
}

fn units(pool: &mut BytePool, value: &[u16]) -> u32 {
    let i = pool.len();
    for c in char::decode_utf16(value.iter().copied()) {
        match c {
            Ok(c) => pool.bytes.extend(c.encode_utf8(&mut [0; 4]).as_bytes()),
            Err(e) => {
                let u = e.unpaired_surrogate();
                pool.bytes.extend([0xed, 0x80 | ((u >> 6) & 63) as u8, 0x80 | (u & 63) as u8]);
            }
        }
    }
    pool.ends.push(pool.bytes.len() as u32);
    i as u32
}

impl From<DeltaBatch> for EditEvents {
    fn from(b: DeltaBatch) -> Self {
        let mut out = Self::default();
        let (marked_start, marked_end) = span(b.marked);
        out.batches.push(EditBatch {
            sid: b.sid as f64, from_rev: b.from_rev as f64, to_rev: b.to_rev as f64,
            start: b.sel.anchor, end: b.sel.focus, marked_start, marked_end, ..Default::default()
        });
        for a in b.acks {
            out.acknowledgments.push(EditAck {
                base_rev: a.base_rev as f64, status: a.status.code(),
                rev: if let RewriteStatus::Applied(r) = a.status { r as f64 } else { -1. },
                ..Default::default()
            });
        }
        for op in b.ops {
            let (marked_start, marked_end) = span(op.marked_after);
            out.mutations.push(EditMutation {
                rev: op.rev as f64, start: op.range.start, end: op.range.end,
                text: units(&mut out.strings, &op.inserted), composition: op.comp,
                origin: op.origin.code(), input_type: op.input_type.code(),
                anchor: op.sel_after.anchor, focus: op.sel_after.focus, marked_start, marked_end,
                ..Default::default()
            });
        }
        out
    }
}

impl EditEvents {
    pub(crate) fn push_units(&mut self, text: &[u16]) { units(&mut self.strings, text); }
    pub(crate) fn surface(sid: u64, b: SurfaceBatch) -> Self {
        let mut out = Self::default();
        let (a, h) = match b.selection {
            SurfaceSelection::Text { anchor, head } => (anchor, head),
            SurfaceSelection::Node(id) => (Point { leaf: id, offset: 0 }, Point { leaf: 0, offset: 0 }),
        };
        let (leaf, r) = b.composing.unwrap_or((0, 0..0));
        out.batches.push(EditBatch {
            sid: sid as f64, to_rev: b.rev as f64, anchor: a.leaf as f64, head: h.leaf as f64,
            start: a.offset, end: h.offset, composing: leaf as f64, marked_start: r.start, marked_end: r.end,
            ..Default::default()
        });
        for m in b.mutations {
            out.mutations.push(EditMutation {
                seq: m.seq, leaf: m.leaf as f64, start: m.range.start, end: m.range.end,
                text: units(&mut out.strings, &m.insert), composition: m.composition, ..Default::default()
            });
        }
        let pool = &mut out.strings;
        for (seq, intent) in b.intents {
            let mut row = EditIntent { seq, ..Default::default() };
            match intent {
                Intent::Key { key, code, mods } => {
                    row.name = push(pool, &key);
                    row.data = push(pool, &code);
                    row.mods = mods;
                }
                Intent::BeforeInput { input_type, data, range } => {
                    row.kind = 1;
                    row.name = push(pool, input_type);
                    row.data = data.map_or(u32::MAX, |s| push(pool, &s));
                    if let Some([a, h]) = range {
                        row.anchor = a.leaf as f64;
                        row.head = h.leaf as f64;
                        row.start = a.offset;
                        row.end = h.offset;
                    }
                }
                Intent::Drop(ref items) | Intent::Paste(ref items) => {
                    row.kind = if matches!(intent, Intent::Paste(_)) { 2 } else { 3 };
                    row.items = items.len() as u32;
                    for item in items {
                        out.transfers.push(EditTransfer { mime: push(pool, &item.mime), data: push(pool, &item.data) });
                    }
                }
            }
            out.intents.push(row);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapis_edit::{InputType, Op, Origin, Selection, protocol::RewriteAck, utf16};

    #[test]
    fn edit_events_fixture() {
        let op = |rev, pos, text: &str, origin, input_type, comp, marked_after| Op {
            rev, range: pos..pos, inserted: utf16(text).into(), origin, input_type, comp,
            sel_after: Selection::caret(pos + text.encode_utf16().count() as u32), marked_after,
        };
        let packet = EditEvents::from(DeltaBatch {
            sid: 7, from_rev: 3, to_rev: 5, sel: Selection::caret(1), marked: None,
            acks: vec![RewriteAck { base_rev: 3, status: RewriteStatus::Applied(5) }],
            ops: vec![
                op(4, 0, "a", Origin::Key, InputType::InsertText, 0, None),
                op(5, 1, "😀", Origin::Ime, InputType::InsertCompositionText, 3, Some(1..3)),
            ],
        }).encode().unwrap();
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/lapis/test/host/edit-events.bin");
        if std::env::var("LITH_UPDATE_GOLDEN").as_deref() == Ok("1") { std::fs::write(path, &packet).unwrap(); }
        assert_eq!(std::fs::read(path).unwrap(), packet);
    }
}
