//! UI icon registration; immutable Arc data can outlive the UI on a queue.
#![forbid(unsafe_code)]
use std::sync::Arc;
#[derive(Debug)]
pub struct IconData {
    pub data: Vec<u8>,
    pub offsets: Vec<u32>,
}
#[derive(Default)]
pub struct Icons {
    registered: Option<Arc<IconData>>,
}
impl Icons {
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn data(&self) -> Option<Arc<IconData>> {
        self.registered.clone()
    }
    /// Same UTF-16 low-byte encoding and `t` delimiter as UiIcons.register.
    /// The returned Arc is the UploadIcons payload; each side drops its own Arc.
    pub fn register(&mut self, text: &str) -> Result<Arc<IconData>, &'static str> {
        self.register_iter(text.encode_utf16())
    }
    pub fn register_units(&mut self, units: &[u16]) -> Result<Arc<IconData>, &'static str> {
        self.register_iter(units.iter().copied())
    }
    fn register_iter(
        &mut self,
        units: impl IntoIterator<Item = u16>,
    ) -> Result<Arc<IconData>, &'static str> {
        if self.registered.is_some() {
            return Err("lapis: registerIcons called twice");
        }
        let mut data = Vec::new();
        const BAD: &str = "lapis: registerIcons: malformed icon data";
        let mut offsets = vec![0];
        let mut start = 0;
        for c in units {
            if c == 116 {
                // atlas::flatten reads 4 bytes per point, 12 per cubic. Repeated
                // operands share the command, but never cross an icon boundary.
                let mut record: &[u8] = &data[start..];
                while let Some((&cmd, rest)) = record.split_first() {
                    let width = match cmd {
                        b'p' | b'q' => 4,
                        b'r' => 12,
                        b's' => { record = rest; continue; }
                        // Without a command the rasterizer stops without reading coordinates.
                        _ if cmd < b'p' => break,
                        _ => return Err(BAD),
                    };
                    let len = rest.iter().take_while(|&&b| b < b'p').count();
                    if len == 0 || len % width != 0 || rest[..len].iter().any(|&b| b < b'0') {
                        return Err(BAD);
                    }
                    record = &rest[len..];
                }
                start = data.len();
                offsets.push(u32::try_from(start).map_err(|_| BAD)?);
            } else {
                data.push(c as u8);
            }
        }
        if start != data.len() {
            return Err(BAD);
        }
        if offsets.len() - 1 > crate::atlas::MAX_ICONS {
            return Err("lapis: registerIcons: too many icons (at most 65535)");
        }
        let data = Arc::new(IconData { data, offsets });
        self.registered = Some(data.clone());
        Ok(data)
    }
    fn mask(&self, icon: i32, size: f64) -> Option<((i32, i32, i32, i32), Vec<u8>)> {
        let data = self.registered.as_ref()?;
        if icon < 0 || size <= 0.0 || size.is_nan() || size > 512.0 {
            return None;
        }
        crate::atlas::icon_mask(
            &data.data,
            &data.offsets,
            icon as u32,
            (size * 4.0).round_ties_even() / 4.0,
        )
    }
    pub fn checksum(&self, icon: i32, size: f64) -> u32 {
        let Some(((l, t, w, h), pixels)) = self.mask(icon, size) else {
            return 0;
        };
        [l, t, w, h]
            .into_iter()
            .flat_map(i32::to_le_bytes)
            .chain(pixels)
            .fold(0x811c9dc5, |hash, b| {
                (hash ^ b as u32).wrapping_mul(16777619)
            })
    }
    pub fn art(&self, icon: i32, size: f64) -> String {
        let Some(((_, _, w, h), pixels)) = self.mask(icon, size) else {
            return String::new();
        };
        if w <= 0 || h <= 0 {
            return String::new();
        }
        let mut out = String::new();
        let ramp = b" .:-=+*#%@";
        for row in pixels.chunks(w as usize) {
            for &v in row {
                out.push(ramp[(v as usize * 9 + 127) / 255] as char);
            }
            out.push('\n');
        }
        out
    }
}

#[test]
fn lp20_icon_operands_stay_inside_each_record() {
    let mut icons = Icons::default();
    for bad in ["p0t", "p0000q00tp0000t", "p0000r00000000000t", "p00000t", "p000!t", "p0000"] {
        assert!(icons.register(bad).is_err(), "{bad}");
        assert!(icons.data().is_none());
    }
    icons.register("p0000ooooq0000r000000000000stt").unwrap();
    assert_ne!(icons.checksum(0, 12.0), 0);
    // The number of an icon has 16 bits everywhere.
    assert!(Icons::default().register(&"t".repeat(65536)).is_err());
    assert!(Icons::default().register(&"t".repeat(65535)).is_ok());
}
