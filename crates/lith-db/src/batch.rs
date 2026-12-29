//! SqlRowBatch, shared by every backend: SQLite (`sqlite::engine`) and the
//! PostgreSQL / MySQL servers (`server`) build the same packet, and @typelith/db reads it with the
//! reader generated from the same definition ([`wire::SqlRowBatch`],
//! `packages/db/src/wire/sql-row-batch.gen.ts`). Fixed sections are column-major. Strings and
//! blobs each use count + 1 byte offsets followed by a contiguous pool (SegWire
//! Offsets). A backend hands cells over as [`CellRef`]; nothing here knows a driver.
use lith::sab::schema::{Channel, Layout};
use lith::SharedBytes;

pub mod wire {
    include!("batch_wire.gen.rs");
}

pub use wire::{BLOB, INT64, INTEGER, MIXED, NULL, REAL, SqlValueTag, TEXT};

/// JS's safe integer bound 2^53 − 1
pub const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub fn safe(value: i64) -> bool {
    (-MAX_SAFE..=MAX_SAFE).contains(&value)
}

pub const LIMIT: usize = 1024 * 1024;
const SCHEMA: Channel = wire::SqlRowBatch::SCHEMA;
const HEADER: usize = SCHEMA.header_bytes();
const STRINGS: usize = wire::SqlRowBatch::STRINGS;
const BLOBS: usize = wire::SqlRowBatch::BLOBS;

/// Where a batch is written: the shared segment, or (tests) a private byte vector.
pub(crate) trait Sink {
    fn bytes(&self, at: usize, data: &[u8]) -> lith::Result<()>;
    fn words(&self, at: usize, data: &[u32]) -> lith::Result<()>;
    fn numbers(&self, at: usize, data: &[f64]) -> lith::Result<()>;
    fn integers(&self, at: usize, data: &[i64]) -> lith::Result<()>;
}

impl Sink for SharedBytes {
    fn bytes(&self, at: usize, data: &[u8]) -> lith::Result<()> { self.write_atomic_bytes(at, data) }
    fn words(&self, at: usize, data: &[u32]) -> lith::Result<()> { self.write_pod_atomic(at, data) }
    fn numbers(&self, at: usize, data: &[f64]) -> lith::Result<()> { self.write_pod_atomic(at, data) }
    fn integers(&self, at: usize, data: &[i64]) -> lith::Result<()> { self.write_pod_atomic(at, data) }
}

#[derive(Debug, Default)]
pub struct Pool {
    pub ends: Vec<u32>,
    data: Vec<u8>,
}

impl Pool {
    pub fn push(&mut self, bytes: &[u8]) {
        self.data.extend_from_slice(bytes);
        self.ends.push(self.data.len() as u32);
    }
    fn size(&self) -> usize { (self.ends.len() + 1) * 4 + self.data.len() }

    // Offset entries for each column refer to the combined pool. Shift
    // offsets in place before publication, never concatenate the payload.
    fn publish(&mut self, out: &impl Sink, offset: &mut usize, data: &mut usize, base: usize) -> lith::Result<()> {
        let shift = (*data - base) as u32;
        if shift != 0 {
            for end in &mut self.ends { *end += shift; }
        }
        out.words(*offset, &self.ends)?;
        out.bytes(*data, &self.data)?;
        *offset += self.ends.len() * 4;
        *data += self.data.len();
        Ok(())
    }
    pub fn owned(self) -> lith::OwnedBytes {
        let mut bytes = Vec::with_capacity(self.size());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        for end in self.ends { bytes.extend_from_slice(&end.to_le_bytes()); }
        bytes.extend_from_slice(&self.data);
        lith::OwnedBytes::copy_from_slice(&bytes)
    }
    #[cfg(any(test, feature = "test-codecs"))]
    pub fn next(&self, index: &mut usize) -> &[u8] {
        let start = if *index == 0 { 0 } else { self.ends[*index - 1] };
        *index += 1;
        &self.data[start as usize..self.ends[*index - 1] as usize]
    }
}

/// The rows of one [`wire::SqlRowBatch`] packet, per column (written in place; @typelith/db reads it with the
/// generated `SqlRowBatchReader`).
#[derive(Debug, Default)]
pub struct SqlRowBatch {
    pub rows: usize,
    pub columns: usize,
    pub done: bool,
    pub kinds: Vec<u8>,
    pub data: Vec<Column>,
}

impl SqlRowBatch {
    // One private reusable SAB per statement. Only the synchronous decoder sees
    // it. Oversize singletons never displace or inflate the regular slot.
    pub fn publish(self, slot: &mut Option<SharedBytes>, generation: u32) -> lith::Result<SharedBytes> {
        let layout = self.layout(generation)?;
        let out = if layout.total > LIMIT {
            SharedBytes::new(layout.total)?
        } else {
            if slot.as_ref().is_none_or(|s| s.len() < layout.total) {
                *slot = Some(SharedBytes::new(layout.total.next_power_of_two())?);
            }
            slot.as_ref().unwrap().clone()
        };
        self.write(&out, &layout)?;
        Ok(out)
    }

    fn layout(&self, generation: u32) -> lith::Result<Layout> {
        // (count, bytes) per section, in schema order
        let mut sizes = [(0usize, 0usize); 7];
        sizes[0] = (self.columns, self.columns);
        sizes[STRINGS].1 = 4;
        sizes[BLOBS].1 = 4;
        for c in &self.data {
            for (i, (count, size)) in [
                (c.nulls.len(), c.nulls.len() * 4),
                (c.tags.len(), c.tags.len()),
                (c.numbers.len(), c.numbers.len() * 8),
                (c.wide.len(), c.wide.len() * 8),
                (c.texts.ends.len(), c.texts.size() - 4),
                (c.blobs.ends.len(), c.blobs.size() - 4),
            ].into_iter().enumerate() {
                sizes[i + 1].0 += count;
                sizes[i + 1].1 += size;
            }
        }
        Ok(SCHEMA.layout(&[self.rows as u32, self.columns as u32, self.done as u32, generation], &sizes)?)
    }

    fn write(self, out: &impl Sink, layout: &Layout) -> lith::Result<()> {
        let [kinds, mut nulls, mut tags, mut numbers, mut wide, mut texts, mut blobs] = layout.starts[..] else {
            return Err(lith::Error::Message("SqlRowBatch: schema has 7 sections".into()));
        };
        out.words(0, &layout.header)?;
        out.bytes(kinds, &self.kinds)?;
        out.words(texts, &[0])?;
        out.words(blobs, &[0])?;
        texts += 4;
        blobs += 4;
        let count = |pool: fn(&Column) -> &Pool| self.data.iter().map(|c| pool(c).ends.len()).sum::<usize>();
        let text_base = texts + 4 * count(|c| &c.texts);
        let blob_base = blobs + 4 * count(|c| &c.blobs);
        let mut text_data = text_base;
        let mut blob_data = blob_base;
        for mut c in self.data {
            out.words(nulls, &c.nulls)?;
            out.bytes(tags, &c.tags)?;
            out.numbers(numbers, &c.numbers)?;
            out.integers(wide, &c.wide)?;
            nulls += c.nulls.len() * 4;
            tags += c.tags.len();
            numbers += c.numbers.len() * 8;
            wide += c.wide.len() * 8;
            c.texts.publish(out, &mut texts, &mut text_data, text_base)?;
            c.blobs.publish(out, &mut blobs, &mut blob_data, blob_base)?;
        }
        Ok(())
    }
}

/// One cell as a backend reads it. Text is UTF-8.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CellRef<'a> {
    Null,
    Integer(i64),
    Real(f64),
    Text(&'a [u8]),
    Blob(&'a [u8]),
}

/// A row that does not fit a shared segment at all.
#[derive(Debug)]
pub struct Oversize;

impl std::fmt::Display for Oversize {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("lith-db: row exceeds shared buffer limit")
    }
}

#[derive(Debug, Default)]
pub struct Column {
    kind: u8,
    pub nulls: Vec<u32>,
    pub tags: Vec<u8>,
    pub numbers: Vec<f64>,
    pub wide: Vec<i64>,
    pub texts: Pool,
    pub blobs: Pool,
}

impl Column {
    fn push(&mut self, row: usize, value: CellRef<'_>) {
        if row.is_multiple_of(32) { self.nulls.push(0); }
        let (tag, number) = match value {
            CellRef::Null => {
                self.nulls[row / 32] |= 1 << (row % 32);
                (NULL, 0.)
            }
            CellRef::Integer(v) if safe(v) => (INTEGER, v as f64),
            CellRef::Integer(v) => { self.wide.push(v); (INT64, 0.) }
            CellRef::Real(v) => (REAL, v),
            CellRef::Text(v) => { self.texts.push(v); (TEXT, 0.) }
            CellRef::Blob(v) => { self.blobs.push(v); (BLOB, 0.) }
        };
        self.kind = match (self.kind, tag) {
            (NULL, t) => t,
            (k, NULL) => k,
            (INTEGER, INT64) | (INT64, INTEGER) => INT64,
            (k, t) if k == t => k,
            _ => MIXED,
        };
        self.tags.push(tag);
        if matches!(self.kind, INTEGER | REAL | MIXED) || !self.numbers.is_empty() || tag == INTEGER {
            self.numbers.resize(row, 0.);
            self.numbers.push(number);
        }
    }
    fn finish(&mut self) {
        if self.kind == INT64 {
            // A later REAL or TEXT could have made this MIXED, so promote
            // earlier exact integers only once the column kind is final.
            if !self.numbers.is_empty() {
                let mut wide = self.wide.iter();
                let mut all = Vec::with_capacity(self.tags.len());
                for (r, &tag) in self.tags.iter().enumerate() {
                    match tag {
                        INTEGER => all.push(self.numbers[r] as i64),
                        INT64 => all.push(*wide.next().unwrap()),
                        _ => {}
                    }
                }
                self.wide = all;
                self.numbers.clear();
            }
        }
        if self.kind != MIXED { self.tags.clear(); }
    }
}

pub struct Builder {
    columns: Vec<Column>,
    pub rows: usize,
    size: usize,
}

impl Builder {
    pub fn new(width: usize) -> Self {
        Self { columns: (0..width).map(|_| Column::default()).collect(), rows: 0, size: HEADER + width + 64 }
    }
    pub fn full(&self) -> bool { self.size >= LIMIT }

    pub fn width(&self) -> usize { self.columns.len() }

    // Reserve the worst-case fixed width before accepting a row. If the
    // source already advanced, encode exactly that row into the next segment.
    // Hold borrowed cells until the destination segment is known. In particular
    // sqlite3_column_* must only run once per column, even across a spill.
    pub fn push_row<'r, E: From<Oversize>>(&mut self, get: impl Fn(usize) -> Result<CellRef<'r>, E>) -> Result<Option<Self>, E> {
        let mut local = [CellRef::Null; 32];
        let mut wide;
        let cells = if self.width() <= local.len() {
            &mut local[..self.width()]
        } else {
            wide = vec![CellRef::Null; self.width()];
            &mut wide[..]
        };
        let mut bytes = cells.len() * 21;
        for (i, cell) in cells.iter_mut().enumerate() {
            *cell = get(i)?;
            if let CellRef::Text(v) | CellRef::Blob(v) = *cell { bytes += v.len(); }
        }
        if bytes > i32::MAX as usize - HEADER - cells.len() - 64 {
            return Err(Oversize.into());
        }
        let mut pending = (self.rows != 0 && self.size + bytes > LIMIT).then(|| Self::new(cells.len()));
        let dest = pending.as_mut().unwrap_or(self);
        for (column, cell) in dest.columns.iter_mut().zip(cells) {
            column.push(dest.rows, *cell);
        }
        dest.size += bytes;
        dest.rows += 1;
        Ok(pending)
    }
    pub fn finish(mut self, done: bool) -> SqlRowBatch {
        let kinds = self.columns.iter_mut().map(|column| {
            column.finish();
            column.kind
        }).collect();
        SqlRowBatch { rows: self.rows, columns: self.columns.len(), done, data: self.columns, kinds }
    }
}

#[cfg(any(test, feature = "test-codecs"))]
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

#[cfg(any(test, feature = "test-codecs"))]
impl SqlRowBatch {
    pub fn is_null(&self, column: usize, row: usize) -> bool {
        self.data[column].nulls[row / 32] & (1 << (row % 32)) != 0
    }

    pub fn decode(&self) -> Vec<Vec<Value>> {
        let mut out = vec![Vec::with_capacity(self.columns); self.rows];
        for (c, col) in self.data.iter().enumerate() {
            let mut wide = col.wide.iter();
            let (mut text, mut blob) = (0, 0);
            for (r, row) in out.iter_mut().enumerate() {
                let tag = if col.kind == MIXED { col.tags[r] } else if self.is_null(c, r) { NULL } else { col.kind };
                row.push(match tag {
                    NULL => Value::Null,
                    INTEGER => Value::Integer(col.numbers[r] as i64),
                    INT64 => Value::Integer(*wide.next().unwrap()),
                    REAL => Value::Real(col.numbers[r]),
                    TEXT => Value::Text(String::from_utf8_lossy(col.texts.next(&mut text)).into_owned()),
                    BLOB => Value::Blob(col.blobs.next(&mut blob).to_vec()),
                    other => panic!("bad tag {other}"),
                });
            }
        }
        out
    }
}

#[test]
fn ps3_one_read_per_column() {
    let reads = std::cell::Cell::new(0);
    let mut builder = Builder::new(4);
    for _ in 0..1024 {
        let next = builder.push_row(|i| {
            reads.set(reads.get() + 1);
            Ok::<_, Oversize>([CellRef::Null, CellRef::Integer(7), CellRef::Text(b"x"), CellRef::Blob(b"y")][i])
        }).unwrap();
        assert!(next.is_none());
    }
    assert_eq!(builder.rows, 1024);
    eprintln!("PS3 column_reads={}", reads.get());
    assert_eq!(reads.get(), 4096);
}

#[cfg(test)]
mod wire_tests {
    use super::*;
    use std::cell::RefCell;

    struct Bytes(RefCell<Vec<u8>>);
    impl Bytes {
        fn put(&self, at: usize, data: impl IntoIterator<Item = u8>) {
            let mut out = self.0.borrow_mut();
            for (i, b) in data.into_iter().enumerate() { out[at + i] = b; }
        }
    }
    impl Sink for Bytes {
        fn bytes(&self, at: usize, data: &[u8]) -> lith::Result<()> { self.put(at, data.iter().copied()); Ok(()) }
        fn words(&self, at: usize, data: &[u32]) -> lith::Result<()> { self.put(at, data.iter().flat_map(|v| v.to_le_bytes())); Ok(()) }
        fn numbers(&self, at: usize, data: &[f64]) -> lith::Result<()> { self.put(at, data.iter().flat_map(|v| v.to_le_bytes())); Ok(()) }
        fn integers(&self, at: usize, data: &[i64]) -> lith::Result<()> { self.put(at, data.iter().flat_map(|v| v.to_le_bytes())); Ok(()) }
    }

    /// The rows packages/db/test/segment.test.mjs decodes from the fixture this test pins.
    fn sample() -> SqlRowBatch {
        let rows: [[CellRef<'static>; 5]; 3] = [
            [CellRef::Integer(1), CellRef::Text("中文".as_bytes()), CellRef::Real(1.5), CellRef::Integer(1 << 60), CellRef::Blob(&[1, 2])],
            [CellRef::Null, CellRef::Text("😀".as_bytes()), CellRef::Text(b"x"), CellRef::Integer(-5), CellRef::Null],
            [CellRef::Integer(-(1 << 53) + 1), CellRef::Text(b""), CellRef::Blob(&[255]), CellRef::Null, CellRef::Blob(&[])],
        ];
        let mut builder = Builder::new(5);
        for row in rows {
            assert!(builder.push_row(|i| Ok::<_, Oversize>(row[i])).unwrap().is_none());
        }
        builder.finish(true)
    }

    #[test]
    fn writes_the_fixture_typescript_reads() {
        let batch = sample();
        let layout = batch.layout(7).unwrap();
        let out = Bytes(RefCell::new(vec![0; layout.total]));
        batch.write(&out, &layout).unwrap();
        let bytes = out.0.into_inner();
        let packet = wire::SqlRowBatch::decode(&bytes).unwrap();
        assert_eq!((packet.rows, packet.columns, packet.done, packet.generation, packet.strings.len()), (3, 5, 1, 7, 4));
        assert_eq!(packet.encode().unwrap(), bytes, "the in-place writer and the generated codec agree");
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/db/test/fixtures/sql-row-batch.bin");
        if std::env::var("LITH_UPDATE_GOLDEN").as_deref() == Ok("1") { std::fs::write(path, &bytes).unwrap(); }
        assert_eq!(std::fs::read(path).unwrap(), bytes, "SqlRowBatch bytes changed: rerun with LITH_UPDATE_GOLDEN=1 and the TS test");
    }
}
