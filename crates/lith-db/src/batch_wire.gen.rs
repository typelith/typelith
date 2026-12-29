// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

pub struct SqlRowBatch {
    pub rows: u32,
    pub columns: u32,
    pub done: u32,
    pub generation: u32,
    pub column_kinds: ::std::vec::Vec<u8>,
    pub null_bitmap: ::std::vec::Vec<u32>,
    pub cell_tags: ::std::vec::Vec<u8>,
    pub numbers: ::std::vec::Vec<f64>,
    pub wide_integers: ::std::vec::Vec<i64>,
    pub strings: lith::sab::BytePool,
    pub blobs: lith::sab::BytePool,
}

#[allow(dead_code)]
impl SqlRowBatch {
    pub const SCHEMA: lith::sab::schema::Channel = lith::sab::schema::Channel {
        name: "SqlRowBatch",
        magic: *b"LDB1",
        major: 1,
        version: 0x000183ac,
        direction: lith::sab::schema::Direction::RustToTypeScript,
        control: false,
        header: &["rows", "columns", "done", "generation"],
        sections: &[
            lith::sab::schema::Section {
                name: "column_kinds",
                id: 1,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::U8),
            },
            lith::sab::schema::Section {
                name: "null_bitmap",
                id: 2,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::U32),
            },
            lith::sab::schema::Section {
                name: "cell_tags",
                id: 3,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::U8),
            },
            lith::sab::schema::Section {
                name: "numbers",
                id: 4,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::F64),
            },
            lith::sab::schema::Section {
                name: "wide_integers",
                id: 5,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::I64),
            },
            lith::sab::schema::Section {
                name: "strings",
                id: 6,
                body: lith::sab::schema::Body::Pool,
            },
            lith::sab::schema::Section {
                name: "blobs",
                id: 7,
                body: lith::sab::schema::Body::Pool,
            },
        ],
        typescript: "packages/db/src/wire/sql-row-batch.gen.ts",
    };
    pub const COLUMN_KINDS: usize = 0;
    pub const NULL_BITMAP: usize = 1;
    pub const CELL_TAGS: usize = 2;
    pub const NUMBERS: usize = 3;
    pub const WIDE_INTEGERS: usize = 4;
    pub const STRINGS: usize = 5;
    pub const BLOBS: usize = 6;

    pub fn encode(&self) -> lith::sab::Result<::std::vec::Vec<u8>> {
        Self::SCHEMA.encode(
            &[self.rows, self.columns, self.done, self.generation],
            &[
                &self.column_kinds as &dyn lith::sab::schema::SectionData,
                &self.null_bitmap as &dyn lith::sab::schema::SectionData,
                &self.cell_tags as &dyn lith::sab::schema::SectionData,
                &self.numbers as &dyn lith::sab::schema::SectionData,
                &self.wide_integers as &dyn lith::sab::schema::SectionData,
                &self.strings as &dyn lith::sab::schema::SectionData,
                &self.blobs as &dyn lith::sab::schema::SectionData,
            ],
        )
    }

    pub fn decode(packet: &[u8]) -> lith::sab::Result<Self> {
        let packet = lith::sab::schema::Packet::new(packet);
        Ok(Self {
            rows: packet.word(8),
            columns: packet.word(12),
            done: packet.word(16),
            generation: packet.word(20),
            column_kinds: lith::sab::schema::SectionData::read(&packet, 0)?,
            null_bitmap: lith::sab::schema::SectionData::read(&packet, 1)?,
            cell_tags: lith::sab::schema::SectionData::read(&packet, 2)?,
            numbers: lith::sab::schema::SectionData::read(&packet, 3)?,
            wide_integers: lith::sab::schema::SectionData::read(&packet, 4)?,
            strings: lith::sab::schema::SectionData::read(&packet, 5)?,
            blobs: lith::sab::schema::SectionData::read(&packet, 6)?,
        })
    }
}

const _: () = {
    assert!(
        SqlRowBatch::SCHEMA.version() == 0x000183ac
            && lith::sab::slot::FREE == 0
            && lith::sab::slot::WRITING == 1
            && lith::sab::slot::READY == 2
            && lith::sab::slot::CONTROL == 64
            && lith::sab::mirror::DATA == 8
            && lith::sab::mirror::RETRIES == 8
    );
};

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SqlValueTag {
    Null = 0,
    Integer = 1,
    Int64 = 2,
    Real = 3,
    Text = 4,
    Blob = 5,
    Mixed = 6,
    Bool = 7,
    Date = 8,
}

#[allow(dead_code)]
impl SqlValueTag {
    pub const fn from_u8(value: u8) -> Option<Self> {
        match value {
            0 => Some(Self::Null),
            1 => Some(Self::Integer),
            2 => Some(Self::Int64),
            3 => Some(Self::Real),
            4 => Some(Self::Text),
            5 => Some(Self::Blob),
            6 => Some(Self::Mixed),
            7 => Some(Self::Bool),
            8 => Some(Self::Date),
            _ => None,
        }
    }
}
pub const NULL: u8 = SqlValueTag::Null as u8;
pub const INTEGER: u8 = SqlValueTag::Integer as u8;
pub const INT64: u8 = SqlValueTag::Int64 as u8;
pub const REAL: u8 = SqlValueTag::Real as u8;
pub const TEXT: u8 = SqlValueTag::Text as u8;
pub const BLOB: u8 = SqlValueTag::Blob as u8;
pub const MIXED: u8 = SqlValueTag::Mixed as u8;
pub const BOOL: u8 = SqlValueTag::Bool as u8;
pub const DATE: u8 = SqlValueTag::Date as u8;
