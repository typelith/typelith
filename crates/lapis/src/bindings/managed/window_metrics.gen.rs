// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WindowMetrics {
    pub inner_width: f64,
    pub inner_height: f64,
    pub device_pixel_ratio: f64,
    pub max_fps: f64,
    pub safe_area_top: f64,
    pub safe_area_right: f64,
    pub safe_area_bottom: f64,
    pub safe_area_left: f64,
    pub keyboard_height: f64,
    pub keyboard_duration_ms: f64,
    pub keyboard_curve: f64,
    pub font_scale: f64,
    pub dark: bool,
    pub high_contrast: bool,
    pub reduced_motion: bool,
    pub active: bool,
    pub primary_pointer: u32,
    pub can_hover: bool,
    pub state: u32,
    pub title_bar_left: f64,
    pub title_bar_height: f64,
}

impl lith_core::sab::schema::Row for WindowMetrics {
    const FIELDS: &'static [lith_core::sab::schema::Field] = &[
        lith_core::sab::schema::Field { name: "inner_width", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "inner_height", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "device_pixel_ratio", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "max_fps", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "safe_area_top", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "safe_area_right", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "safe_area_bottom", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "safe_area_left", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "keyboard_height", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "keyboard_duration_ms", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "keyboard_curve", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "font_scale", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "dark", scalar: lith_core::sab::schema::Scalar::Bool },
        lith_core::sab::schema::Field { name: "high_contrast", scalar: lith_core::sab::schema::Scalar::Bool },
        lith_core::sab::schema::Field { name: "reduced_motion", scalar: lith_core::sab::schema::Scalar::Bool },
        lith_core::sab::schema::Field { name: "active", scalar: lith_core::sab::schema::Scalar::Bool },
        lith_core::sab::schema::Field { name: "primary_pointer", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "can_hover", scalar: lith_core::sab::schema::Scalar::Bool },
        lith_core::sab::schema::Field { name: "state", scalar: lith_core::sab::schema::Scalar::U32 },
        lith_core::sab::schema::Field { name: "title_bar_left", scalar: lith_core::sab::schema::Scalar::F64 },
        lith_core::sab::schema::Field { name: "title_bar_height", scalar: lith_core::sab::schema::Scalar::F64 },
    ];

    fn encode(&self, out: &mut [u32]) {
        { let b = self.inner_width.to_bits(); out[0] = b as u32; out[1] = (b >> 32) as u32; }
        { let b = self.inner_height.to_bits(); out[2] = b as u32; out[3] = (b >> 32) as u32; }
        { let b = self.device_pixel_ratio.to_bits(); out[4] = b as u32; out[5] = (b >> 32) as u32; }
        { let b = self.max_fps.to_bits(); out[6] = b as u32; out[7] = (b >> 32) as u32; }
        { let b = self.safe_area_top.to_bits(); out[8] = b as u32; out[9] = (b >> 32) as u32; }
        { let b = self.safe_area_right.to_bits(); out[10] = b as u32; out[11] = (b >> 32) as u32; }
        { let b = self.safe_area_bottom.to_bits(); out[12] = b as u32; out[13] = (b >> 32) as u32; }
        { let b = self.safe_area_left.to_bits(); out[14] = b as u32; out[15] = (b >> 32) as u32; }
        { let b = self.keyboard_height.to_bits(); out[16] = b as u32; out[17] = (b >> 32) as u32; }
        { let b = self.keyboard_duration_ms.to_bits(); out[18] = b as u32; out[19] = (b >> 32) as u32; }
        { let b = self.keyboard_curve.to_bits(); out[20] = b as u32; out[21] = (b >> 32) as u32; }
        { let b = self.font_scale.to_bits(); out[22] = b as u32; out[23] = (b >> 32) as u32; }
        out[24] = u32::from(self.dark);
        out[25] = u32::from(self.high_contrast);
        out[26] = u32::from(self.reduced_motion);
        out[27] = u32::from(self.active);
        out[28] = self.primary_pointer;
        out[29] = u32::from(self.can_hover);
        out[30] = self.state;
        { let b = self.title_bar_left.to_bits(); out[31] = b as u32; out[32] = (b >> 32) as u32; }
        { let b = self.title_bar_height.to_bits(); out[33] = b as u32; out[34] = (b >> 32) as u32; }
    }

    fn decode(words: &[u32]) -> Self {
        Self {
            inner_width: f64::from_bits(u64::from(words[0]) | (u64::from(words[1]) << 32)),
            inner_height: f64::from_bits(u64::from(words[2]) | (u64::from(words[3]) << 32)),
            device_pixel_ratio: f64::from_bits(u64::from(words[4]) | (u64::from(words[5]) << 32)),
            max_fps: f64::from_bits(u64::from(words[6]) | (u64::from(words[7]) << 32)),
            safe_area_top: f64::from_bits(u64::from(words[8]) | (u64::from(words[9]) << 32)),
            safe_area_right: f64::from_bits(u64::from(words[10]) | (u64::from(words[11]) << 32)),
            safe_area_bottom: f64::from_bits(u64::from(words[12]) | (u64::from(words[13]) << 32)),
            safe_area_left: f64::from_bits(u64::from(words[14]) | (u64::from(words[15]) << 32)),
            keyboard_height: f64::from_bits(u64::from(words[16]) | (u64::from(words[17]) << 32)),
            keyboard_duration_ms: f64::from_bits(u64::from(words[18]) | (u64::from(words[19]) << 32)),
            keyboard_curve: f64::from_bits(u64::from(words[20]) | (u64::from(words[21]) << 32)),
            font_scale: f64::from_bits(u64::from(words[22]) | (u64::from(words[23]) << 32)),
            dark: words[24] != 0,
            high_contrast: words[25] != 0,
            reduced_motion: words[26] != 0,
            active: words[27] != 0,
            primary_pointer: words[28],
            can_hover: words[29] != 0,
            state: words[30],
            title_bar_left: f64::from_bits(u64::from(words[31]) | (u64::from(words[32]) << 32)),
            title_bar_height: f64::from_bits(u64::from(words[33]) | (u64::from(words[34]) << 32)),
        }
    }
}

#[allow(dead_code)]
impl WindowMetrics {
    pub const SCHEMA: lith_core::sab::schema::Mirror = lith_core::sab::schema::Mirror {
        name: "WindowMetrics",
        major: 1,
        version: 0x0001e791,
        fields: <Self as lith_core::sab::schema::Row>::FIELDS,
        typescript: "packages/lapis/src/protocol/window-metrics.gen.ts",
    };
}

const _: () = {
    assert!(
        WindowMetrics::SCHEMA.version() == 0x0001e791
            && lith_core::sab::slot::FREE == 0
            && lith_core::sab::slot::WRITING == 1
            && lith_core::sab::slot::READY == 2
            && lith_core::sab::slot::CONTROL == 64
            && lith_core::sab::mirror::DATA == 8
            && lith_core::sab::mirror::RETRIES == 8
    );
};
