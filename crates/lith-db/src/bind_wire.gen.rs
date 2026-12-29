// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

pub struct SqlParameters {
    pub value_tags: ::std::vec::Vec<u8>,
    pub values: lith::sab::BytePool,
}

#[allow(dead_code)]
impl SqlParameters {
    pub const SCHEMA: lith::sab::schema::Channel = lith::sab::schema::Channel {
        name: "SqlParameters",
        magic: *b"BND1",
        major: 1,
        version: 0x0001eec5,
        direction: lith::sab::schema::Direction::TypeScriptToRust,
        control: true,
        header: &[],
        sections: &[
            lith::sab::schema::Section {
                name: "value_tags",
                id: 1,
                body: lith::sab::schema::Body::Fixed(lith::sab::schema::Element::U8),
            },
            lith::sab::schema::Section {
                name: "values",
                id: 2,
                body: lith::sab::schema::Body::Pool,
            },
        ],
        typescript: "packages/db/src/wire/sql-parameters.gen.ts",
    };
    pub const VALUE_TAGS: usize = 0;
    pub const VALUES: usize = 1;

    pub fn encode(&self) -> lith::sab::Result<::std::vec::Vec<u8>> {
        Self::SCHEMA.encode(
            &[],
            &[
                &self.value_tags as &dyn lith::sab::schema::SectionData,
                &self.values as &dyn lith::sab::schema::SectionData,
            ],
        )
    }

    pub fn decode(packet: &[u8]) -> lith::sab::Result<Self> {
        let packet = lith::sab::schema::Packet::new(packet);
        Ok(Self {
            value_tags: lith::sab::schema::SectionData::read(&packet, 0)?,
            values: lith::sab::schema::SectionData::read(&packet, 1)?,
        })
    }
}

const _: () = {
    assert!(
        SqlParameters::SCHEMA.version() == 0x0001eec5
            && lith::sab::slot::FREE == 0
            && lith::sab::slot::WRITING == 1
            && lith::sab::slot::READY == 2
            && lith::sab::slot::CONTROL == 64
            && lith::sab::mirror::DATA == 8
            && lith::sab::mirror::RETRIES == 8
    );
};
