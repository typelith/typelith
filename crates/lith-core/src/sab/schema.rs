//! Wire schemas: the runtime layouts, packet views and typed section codecs ([`Row`], [`SectionData`]) for every
//! SharedArrayBuffer protocol Rust shares with TS. The protocol schemas live in `tools/wire/sab-schemas.ts` and
//! `node tools/gen.mjs --only sab` emits both `*.gen.ts` and `*.gen.rs`. No offset is written by hand on either
//! side.
//!
//! A [`Channel`] is one SegWire packet: a 32-byte header (`magic`, `version`, four channel header words, section
//! count, total bytes), a 16-byte directory entry per section (`id`, `count`, `start`, `bytes`), then the sections,
//! each starting 8-byte aligned. A [`Mirror`] is a seqlock page (`mirror.rs`): version word, schema version word,
//! then the fields.
//!
//! `version = (major << 16) | sha256_16` is emitted directly into generated `SCHEMA` literals by `tools/wire/`
//! (`node tools/gen.mjs --only sab`), where `sha256_16` folds the names, kinds, order and ids of everything above: any
//! change that is not regenerated on both sides makes the reader's version check fail.
use super::{Invalid, Result, SectionKind};

fn invalid() -> Invalid { Invalid }

/// A fixed section's element: its byte stride and TS view.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Element { U8, U32, F64, I64 }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Body {
    Fixed(Element),
    /// `count + 1` u32 end offsets (the first is 0) followed by the bytes they index (SegWire Offsets).
    Pool,
    /// Records of these fields in order (a stride that is a multiple of 8, every f64 / handle 8-byte aligned).
    Rows(&'static [Field]),
}

#[derive(Clone, Copy, Debug)]
pub struct Section { pub name: &'static str, pub id: u32, pub body: Body }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Direction {
    RustToTypeScript,
    /// TS allocates a new SharedArrayBuffer per packet.
    TypeScriptToRust,
    /// TS writes into the one slot of a buffer Rust owns (FREE -> WRITING -> READY); rows sections take their u32 words,
    /// a pool takes its end offsets (from 0) and the bytes they index.
    TypeScriptToRustSlot,
}

#[derive(Clone, Copy, Debug)]
pub struct Channel {
    /// PascalCase type name; the TS file defines `<Name>Reader` or `write<Name>`.
    pub name: &'static str,
    pub magic: [u8; 4],
    pub major: u16,
    pub version: u32,
    pub direction: Direction,
    /// The packet follows a 64-byte slot control line (`slot.rs`) that the writer leaves READY.
    pub control: bool,
    /// Up to four u32 header words (bytes 8..24), snake_case.
    pub header: &'static [&'static str],
    pub sections: &'static [Section],
    /// The generated TS file, relative to `lith/`.
    pub typescript: &'static str,
}

/// `Handle`: a generational id as two u32 words (24-bit slot, generation < 2^29); TS sees
/// `slot + generation * 2^24`, exact below 2^53.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Scalar { U32, F32, F64, Bool, Handle }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Field { pub name: &'static str, pub scalar: Scalar }

#[derive(Clone, Copy, Debug)]
pub struct Mirror {
    pub name: &'static str,
    pub major: u16,
    pub version: u32,
    pub fields: &'static [Field],
    pub typescript: &'static str,
}

impl Element {
    pub const fn stride(self) -> usize {
        match self { Element::U8 => 1, Element::U32 => 4, Element::F64 | Element::I64 => 8 }
    }
}

impl Channel {
    pub const fn magic_word(&self) -> u32 { u32::from_le_bytes(self.magic) }
    pub const fn header_bytes(&self) -> usize { 32 + 16 * self.sections.len() }
    pub const fn version(&self) -> u32 { self.version }
    /// The schema `seg_wire` validates a snapshot against.
    pub fn kinds(&self) -> Vec<(u32, SectionKind)> {
        self.sections.iter().map(|s| (s.id, match s.body {
            Body::Fixed(e) => SectionKind::Fixed(e.stride()),
            Body::Pool => SectionKind::Offsets,
            Body::Rows(fields) => SectionKind::Fixed(4 * fields_words(fields)),
        })).collect()
    }
    /// Header and directory for sections of `(count, bytes)`, in schema order; each section starts 8-byte aligned.
    pub fn layout(&self, header: &[u32], sizes: &[(usize, usize)]) -> Result<Layout> {
        if header.len() != self.header.len() || sizes.len() != self.sections.len() { return Err(invalid()); }
        let mut words = vec![0u32; self.header_bytes() / 4];
        words[0] = self.magic_word();
        words[1] = self.version();
        words[2..2 + header.len()].copy_from_slice(header);
        words[6] = self.sections.len() as u32;
        let mut starts = Vec::with_capacity(sizes.len());
        let mut at = self.header_bytes();
        for (i, (&(count, bytes), section)) in sizes.iter().zip(self.sections).enumerate() {
            let fits = match section.body {
                Body::Fixed(e) => count.checked_mul(e.stride()).is_some_and(|n| n <= bytes),
                Body::Rows(fields) => count.checked_mul(4 * fields_words(fields)).is_some_and(|n| n <= bytes),
                Body::Pool => count.checked_add(1).and_then(|n| n.checked_mul(4)).is_some_and(|n| n <= bytes),
            };
            let end = at.checked_add(bytes).ok_or_else(invalid)?;
            if !fits || end > u32::MAX as usize { return Err(invalid()); }
            let dir = 8 + 4 * i;
            words[dir..dir + 4].copy_from_slice(&[section.id, count as u32, at as u32, bytes as u32]);
            starts.push(at);
            at = end.next_multiple_of(8);
        }
        words[7] = at as u32;
        Ok(Layout { header: words, starts, total: at })
    }
    /// One packet of these header words and sections (in schema order).
    pub fn encode(&self, header: &[u32], sections: &[&dyn SectionData]) -> Result<Vec<u8>> {
        let sizes: Vec<_> = sections.iter().map(|s| s.size()).collect();
        let layout = self.layout(header, &sizes)?;
        let mut out = layout.packet();
        for ((section, &at), &(_, bytes)) in sections.iter().zip(&layout.starts).zip(&sizes) {
            section.write(&mut out[at..at + bytes]);
        }
        Ok(out)
    }
}

impl Layout {
    /// A zeroed packet of `total` bytes with the header and directory written.
    pub fn packet(&self) -> Vec<u8> {
        let mut out = vec![0u8; self.total];
        for (i, w) in self.header.iter().enumerate() { out[4 * i..4 * i + 4].copy_from_slice(&w.to_le_bytes()); }
        out
    }
}

/// Where a writer puts each section of one packet.
#[derive(Debug, PartialEq, Eq)]
pub struct Layout {
    /// Header and directory words, written at the packet start.
    pub header: Vec<u32>,
    /// Packet-relative start of each section.
    pub starts: Vec<usize>,
    /// Packet bytes (header word 7).
    pub total: usize,
}

/// A validated private snapshot of one packet (`seg_wire` checked the directory against the schema).
pub struct Packet<'a> { bytes: &'a [u8] }

impl<'a> Packet<'a> {
    pub fn new(bytes: &'a [u8]) -> Self { Self { bytes } }
    pub fn word(&self, offset: usize) -> u32 {
        u32::from_le_bytes(self.bytes[offset..offset + 4].try_into().unwrap())
    }
    pub fn count(&self, section: usize) -> usize { self.word(36 + 16 * section) as usize }
    pub fn data(&self, section: usize) -> &'a [u8] {
        let start = self.word(40 + 16 * section) as usize;
        &self.bytes[start..start + self.word(44 + 16 * section) as usize]
    }
}

impl Scalar {
    pub const fn words(self) -> usize { match self { Scalar::F64 | Scalar::Handle => 2, _ => 1 } }
}

pub const fn fields_words(fields: &[Field]) -> usize {
    let mut n = 0;
    let mut i = 0;
    while i < fields.len() {
        n += fields[i].scalar.words();
        i += 1;
    }
    n
}

/// Seqlock pages: one control page (`mirror` layout: version, schema version, then `control` fields) guarding
/// tables of fixed rows split into pages of `page_rows`; a page never moves once created.
#[derive(Clone, Copy, Debug)]
pub struct Pages {
    pub name: &'static str,
    pub major: u16,
    pub version: u32,
    pub control: &'static [Field],
    pub page_rows: usize,
    pub tables: &'static [Table],
    pub typescript: &'static str,
}

#[derive(Clone, Copy, Debug)]
pub struct Table { pub name: &'static str, pub fields: &'static [Field] }

impl Pages {
    pub const fn version(&self) -> u32 { self.version }
    /// Bytes of the control page, a multiple of 8.
    pub const fn control_bytes(&self) -> usize { (super::mirror::DATA + 4 * fields_words(self.control)).next_multiple_of(8) }
}

/// Word 0 is the seqlock version, word 1 the schema version, the fields follow (`mirror::DATA`).
impl Mirror {
    pub const fn version(&self) -> u32 { self.version }
    pub const fn data_words(&self) -> usize { fields_words(self.fields) }
    /// Bytes of one page, a multiple of 8.
    pub const fn bytes(&self) -> usize { (super::mirror::DATA + 4 * self.data_words()).next_multiple_of(8) }
}

/// A generational handle as two words (24-bit slot, generation < 2^29); TS sees `slot + generation * 2^24`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Handle { pub slot: u32, pub generation: u32 }

impl Handle {
    /// A handle TS represents exactly, or `Invalid`.
    pub fn new(slot: u32, generation: u32) -> Result<Self> {
        if slot < 1 << 24 && generation < 1 << 29 { Ok(Self { slot, generation }) } else { Err(invalid()) }
    }
}

/// A fixed record of 32-bit words, generated in `*.gen.rs` from `tools/wire/sab-schemas.ts` fields
/// in declaration order (f64 and handles take two words, low first).
pub trait Row: Sized {
    const FIELDS: &'static [Field];
    const WORDS: usize = fields_words(Self::FIELDS);
    /// Write exactly `WORDS` words.
    fn encode(&self, out: &mut [u32]);
    /// Read from exactly `WORDS` words.
    fn decode(words: &[u32]) -> Self;
    fn words(&self) -> Vec<u32> {
        let mut out = vec![0; Self::WORDS];
        self.encode(&mut out);
        out
    }
}

/// A pool section: item `i` is `bytes[ends[i - 1]..ends[i]]` (from 0); on the wire `count + 1` u32 end offsets from 0,
/// then the bytes (SegWire Offsets).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BytePool { pub ends: Vec<u32>, pub bytes: Vec<u8> }

impl BytePool {
    pub fn push(&mut self, item: &[u8]) {
        self.bytes.extend_from_slice(item);
        self.ends.push(self.bytes.len() as u32);
    }
    pub fn len(&self) -> usize { self.ends.len() }
    pub fn is_empty(&self) -> bool { self.ends.is_empty() }
    pub fn item(&self, i: usize) -> Option<&[u8]> {
        let start = if i == 0 { 0 } else { *self.ends.get(i - 1)? as usize };
        self.bytes.get(start..*self.ends.get(i)? as usize)
    }
}

/// One section of a channel struct: `Vec<u8 | u32 | f64 | i64>` fixed, `Vec<impl Row>` rows, [`BytePool`] a pool.
pub trait SectionData {
    /// `(count, bytes)` on the wire.
    fn size(&self) -> (usize, usize);
    /// Fill exactly `size().1` bytes.
    fn write(&self, out: &mut [u8]);
    /// Section `section` of a packet `seg_wire` validated against the schema.
    fn read(packet: &Packet<'_>, section: usize) -> Result<Self> where Self: Sized;
}

fn words_of(bytes: &[u8]) -> impl Iterator<Item = u32> + '_ {
    bytes.as_chunks::<4>().0.iter().map(|w| u32::from_le_bytes(*w))
}

/// A fixed or rows section's bytes: exactly `count` elements of `stride` (every writer leaves no slack).
fn exact<'a>(packet: &Packet<'a>, section: usize, stride: usize) -> Result<&'a [u8]> {
    let data = packet.data(section);
    if packet.count(section).checked_mul(stride) != Some(data.len()) { return Err(invalid()); }
    Ok(data)
}

macro_rules! fixed {
    ($($t:ty),*) => {$(
        impl SectionData for Vec<$t> {
            fn size(&self) -> (usize, usize) { (self.len(), self.len() * size_of::<$t>()) }
            fn write(&self, out: &mut [u8]) {
                for (chunk, v) in out.chunks_exact_mut(size_of::<$t>()).zip(self) { chunk.copy_from_slice(&v.to_le_bytes()); }
            }
            fn read(packet: &Packet<'_>, section: usize) -> Result<Self> {
                let data = exact(packet, section, size_of::<$t>())?;
                Ok(data.chunks_exact(size_of::<$t>()).map(|b| <$t>::from_le_bytes(b.try_into().unwrap())).collect())
            }
        }
    )*};
}
fixed!(u8, u32, f64, i64);

impl<R: Row> SectionData for Vec<R> {
    fn size(&self) -> (usize, usize) { (self.len(), self.len() * 4 * R::WORDS) }
    fn write(&self, out: &mut [u8]) {
        let mut words = vec![0; R::WORDS];
        for (chunk, row) in out.chunks_exact_mut(4 * R::WORDS).zip(self) {
            row.encode(&mut words);
            for (b, w) in chunk.as_chunks_mut::<4>().0.iter_mut().zip(&words) { *b = w.to_le_bytes(); }
        }
    }
    fn read(packet: &Packet<'_>, section: usize) -> Result<Self> {
        let data = exact(packet, section, 4 * R::WORDS)?;
        Ok(data.chunks_exact(4 * R::WORDS).map(|row| R::decode(&words_of(row).collect::<Vec<_>>())).collect())
    }
}

impl SectionData for BytePool {
    fn size(&self) -> (usize, usize) { (self.ends.len(), 4 * (self.ends.len() + 1) + self.bytes.len()) }
    fn write(&self, out: &mut [u8]) {
        let (ends, bytes) = out.split_at_mut(4 * (self.ends.len() + 1));
        for (chunk, end) in ends.as_chunks_mut::<4>().0.iter_mut().zip(std::iter::once(&0).chain(&self.ends)) {
            *chunk = end.to_le_bytes();
        }
        bytes.copy_from_slice(&self.bytes);
    }
    fn read(packet: &Packet<'_>, section: usize) -> Result<Self> {
        let (data, count) = (packet.data(section), packet.count(section));
        let (ends, bytes) = data.split_at_checked(4 * (count + 1)).ok_or_else(invalid)?;
        let ends: Vec<u32> = words_of(ends).collect();
        let ordered = ends[0] == 0 && ends.windows(2).all(|w| w[0] <= w[1]) && ends[count] as usize == bytes.len();
        if !ordered { return Err(invalid()); }
        Ok(Self { ends: ends[1..].to_vec(), bytes: bytes.to_vec() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Pair { a: f64, n: u32, on: bool }
    impl Row for Pair {
        const FIELDS: &'static [Field] = &[Field { name: "a", scalar: Scalar::F64 }, Field { name: "n", scalar: Scalar::U32 },
            Field { name: "on", scalar: Scalar::Bool }];
        fn encode(&self, out: &mut [u32]) {
            let bits = self.a.to_bits();
            out.copy_from_slice(&[bits as u32, (bits >> 32) as u32, self.n, u32::from(self.on)]);
        }
        fn decode(w: &[u32]) -> Self { Self { a: f64::from_bits(u64::from(w[0]) | (u64::from(w[1]) << 32)), n: w[2], on: w[3] != 0 } }
    }
    const TEST: Channel = Channel {
        name: "Test", magic: *b"TEST", major: 1, version: 0x0001_7e57, direction: Direction::RustToTypeScript, control: false, header: &["count"],
        sections: &[Section { name: "pairs", id: 1, body: Body::Rows(Pair::FIELDS) }, Section { name: "names", id: 2, body: Body::Pool },
            Section { name: "tags", id: 3, body: Body::Fixed(Element::U8) }],
        typescript: "",
    };

    #[test]
    fn sections_round_trip_and_reject_slack_or_disordered_pools() {
        let mut names = BytePool::default();
        for n in ["", "中文", "x"] { names.push(n.as_bytes()); }
        let pairs = vec![Pair { a: -0.5, n: 7, on: true }, Pair { a: 1e300, n: 0, on: false }];
        let tags = vec![1u8, 2, 3];
        let bytes = TEST.encode(&[9], &[&pairs, &names, &tags]).unwrap();
        let packet = Packet::new(&bytes);
        assert_eq!((packet.word(8), packet.count(0), packet.count(1)), (9, 2, 3));
        let back: Vec<Pair> = SectionData::read(&packet, 0).unwrap();
        assert_eq!((back[0].a, back[0].n, back[0].on, back[1].a), (-0.5, 7, true, 1e300));
        let pool = BytePool::read(&packet, 1).unwrap();
        assert_eq!((pool.item(1), pool.item(2), pool.item(3)), (Some("中文".as_bytes()), Some(&b"x"[..]), None));
        assert_eq!(<Vec<u8>>::read(&packet, 2).unwrap(), tags);
        // A fixed section whose bytes are not exactly count * stride, and a pool whose offsets run backwards.
        let mut slack = bytes.clone();
        slack[36 + 32..][..4].copy_from_slice(&2u32.to_le_bytes());
        assert_eq!(<Vec<u8>>::read(&Packet::new(&slack), 2), Err(Invalid));
        let mut backwards = bytes.clone();
        let ends = packet.word(40 + 16) as usize + 4;
        backwards[ends..ends + 4].copy_from_slice(&7u32.to_le_bytes());
        assert_eq!(BytePool::read(&Packet::new(&backwards), 1), Err(Invalid));
        assert!(Handle::new(1 << 24, 0).is_err() && Handle::new((1 << 24) - 1, (1 << 29) - 1).is_ok());
    }
}
