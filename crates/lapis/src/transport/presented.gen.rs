// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

#[allow(dead_code)]
pub struct Presented {
    scene_sequence_low: u32,
    scene_sequence_high: u32,
    nodes: ::std::vec::Vec<crate::wire::Presented>,
    values: ::std::vec::Vec<crate::wire::ValuePresented>,
}

#[allow(dead_code)]
impl Presented {
    pub const SCHEMA: lith_core::sab::schema::Pages = lith_core::sab::schema::Pages {
        name: "Presented",
        major: 1,
        version: 0x0001df7b,
        control: &[
            lith_core::sab::schema::Field { name: "scene_sequence_low", scalar: lith_core::sab::schema::Scalar::U32 },
            lith_core::sab::schema::Field { name: "scene_sequence_high", scalar: lith_core::sab::schema::Scalar::U32 },
        ],
        page_rows: 4096,
        tables: &[
            lith_core::sab::schema::Table {
                name: "nodes",
                fields: <crate::wire::Presented as lith_core::sab::schema::Row>::FIELDS,
            },
            lith_core::sab::schema::Table {
                name: "values",
                fields: <crate::wire::ValuePresented as lith_core::sab::schema::Row>::FIELDS,
            },
        ],
        typescript: "packages/lapis/src/host/protocol/presented.gen.ts",
    };
    pub const SCENE_SEQUENCE_LOW: usize = 8;
    pub const SCENE_SEQUENCE_HIGH: usize = 12;
}

const _: () = {
    assert!(
        Presented::SCHEMA.version() == 0x0001df7b
            && lith_core::sab::slot::FREE == 0
            && lith_core::sab::slot::WRITING == 1
            && lith_core::sab::slot::READY == 2
            && lith_core::sab::slot::CONTROL == 64
            && lith_core::sab::mirror::DATA == 8
            && lith_core::sab::mirror::RETRIES == 8
    );
};
