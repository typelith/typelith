// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct ValuePresented {
    pub vid: u32,
    pub flags: u32,
    pub seq: u32,
    pub reserved: u32,
    pub value: f64,
    pub velocity: f64,
}

impl lith_core::sab::schema::Row for ValuePresented {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "value_id", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "flags", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "sequence", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "value", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "velocity", scalar: lith_core::sab::schema::Scalar::F64 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.vid;
        out[1] = self.flags;
        out[2] = self.seq;
        out[3] = self.reserved;
        { let b = self.value.to_bits(); out[4] = b as u32; out[5] = (b >> 32) as u32; }
        { let b = self.velocity.to_bits(); out[6] = b as u32; out[7] = (b >> 32) as u32; }
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            vid: words[0],
            flags: words[1],
            seq: words[2],
            reserved: words[3],
            value: f64::from_bits(u64::from(words[4]) | (u64::from(words[5]) << 32)),
            velocity: f64::from_bits(u64::from(words[6]) | (u64::from(words[7]) << 32)),
        }
    }
}

#[repr(C)]
#[allow(non_snake_case)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Presented {
    pub id: u32,
    pub flags: u32,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub scaleX: f32,
    pub scaleY: f32,
    pub opacity: f32,
    pub scrollX: f32,
    pub scrollY: f32,
    pub reserved: u32,
}

impl lith_core::sab::schema::Row for Presented {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "id", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "flags", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "x", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "y", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "width", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "height", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "scale_x", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "scale_y", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "opacity", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "scroll_x", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "scroll_y", scalar: lith_core::sab::schema::Scalar::F32 },
        lith_core::sab::schema::Field { name: "reserved", scalar: lith_core::sab::schema::Scalar::U32 },
    ];

    fn encode(&self, out: &mut [u32]) {
        out[0] = self.id;
        out[1] = self.flags;
        out[2] = self.x.to_bits();
        out[3] = self.y.to_bits();
        out[4] = self.w.to_bits();
        out[5] = self.h.to_bits();
        out[6] = self.scaleX.to_bits();
        out[7] = self.scaleY.to_bits();
        out[8] = self.opacity.to_bits();
        out[9] = self.scrollX.to_bits();
        out[10] = self.scrollY.to_bits();
        out[11] = self.reserved;
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            id: words[0],
            flags: words[1],
            x: f32::from_bits(words[2]),
            y: f32::from_bits(words[3]),
            w: f32::from_bits(words[4]),
            h: f32::from_bits(words[5]),
            scaleX: f32::from_bits(words[6]),
            scaleY: f32::from_bits(words[7]),
            opacity: f32::from_bits(words[8]),
            scrollX: f32::from_bits(words[9]),
            scrollY: f32::from_bits(words[10]),
            reserved: words[11],
        }
    }
}
