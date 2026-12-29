//! Registers fonts carried by the app with CoreText from bytes (feature `text-font`): the safe wrapper of `lith_text_font_data` in
//! `native/text_macos.m`. The bytes are borrowed during the call (CoreText copies them into a `CFData`), nothing is written to disk and there is no
//! global installation (`CTFontManagerCreateFontDescriptorsFromData`).
//!
//! Safety argument: `data` is a valid slice, pointer and length are passed together and only read during the call; the function keeps no pointer. The other arguments are values.

extern "C" {
    fn lith_text_font_data(
        data: *const u8,
        len: usize,
        index: u32,
        wght: f64,
        synth: u32,
        numeric: u32,
    ) -> u32;
}

/// Synthetic italic (when the family has no italic face, CoreText draws with a shear)
pub const SYNTH_ITALIC: u32 = 1;
/// Synthetic bold (when the family has no heavy enough face, stroked at rasterizing)
pub const SYNTH_BOLD: u32 = 2;

/// The `index`-th face in font file bytes (TTF / OTF / TTC; decompress WOFF / WOFF2 first) → font number (numbered like `lith_text_font`, from 1; 0 = failure:
/// not a font, index out of range, table full). `wght`: weight axis of a variable font (None = unset); `synth`: [`SYNTH_ITALIC`] | [`SYNTH_BOLD`]; `numeric`:
/// font-variant-numeric (as in `lith_text_font`).
pub fn font_from_data(data: &[u8], index: u32, wght: Option<f32>, synth: u32, numeric: u32) -> u32 {
    if data.is_empty() {
        return 0;
    }
    // SAFETY: data is a valid slice, pointer and length are passed together, and the function only reads it during the call
    unsafe {
        lith_text_font_data(
            data.as_ptr(),
            data.len(),
            index,
            wght.map_or(-1.0, f64::from),
            synth,
            numeric,
        )
    }
}
