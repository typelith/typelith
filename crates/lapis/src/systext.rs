//! Facade of the platform text backend: layout (UI worker, called by ui::platform_text::SystemFonts) and glyph rasterization (compositor,
//! called by text_glyph / color_glyph) use the same backend; font and face ids mean something only within it.
//!
//! - `coretext`: CoreText on macOS / iOS (platform/text.rs, Objective-C). The default there.
//! - `harfrust`: the pure-Rust backend of feature `text-harfrust` (text_harfrust/: fontique finds fonts and fallbacks, harfrust shapes, read-fonts outlines + zeno raster).
//!   The default elsewhere (Linux); on macOS `LITH_UI_TEXT=harfrust` selects it (comparison and tests).
//!
//! `LITH_UI_TEXT` is read once at the first use in the process and never changes (layout and raster must be the same backend); `Display::parse` validates it beforehand.
#![forbid(unsafe_code)]



pub struct Shaped {
    pub width: f64,
    pub adv: Vec<f32>,
    pub glyph: Vec<u32>,
    pub face: Vec<u32>,
}

/// Glyph bitmap: w × h (device pixels, top to bottom); left is the bitmap's left edge relative to the pen position, top is how far the top edge is above the baseline (y up positive).
/// Mono is 8-bit coverage; color is premultiplied RGBA8 (R G B A in memory).
pub struct Bitmap {
    pub w: i32,
    pub h: i32,
    pub left: i32,
    pub top: i32,
    pub px: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Engine {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    CoreText,
    #[cfg(feature = "text-harfrust")]
    Harfrust,
}

impl Engine {
    pub fn name(self) -> &'static str {
        match self {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            Engine::CoreText => "CoreText",
            #[cfg(feature = "text-harfrust")]
            Engine::Harfrust => "harfrust",
        }
    }
}

/// Default backend of this build: CoreText on macOS / iOS, harfrust elsewhere.
fn default_engine() -> Engine {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    return Engine::CoreText;
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    return Engine::Harfrust;
}

/// Values of `LITH_UI_TEXT`: unset or empty is the default; `coretext` only on macOS / iOS, `harfrust` only in builds with text-harfrust. Others are an error (no silent default).
pub fn parse(v: Option<&str>) -> Result<Engine, String> {
    match v {
        None | Some("") => Ok(default_engine()),
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Some("coretext") => Ok(Engine::CoreText),
        #[cfg(feature = "text-harfrust")]
        Some("harfrust") => Ok(Engine::Harfrust),
        Some(v) => Err(format!(
            "lapis: LITH_UI_TEXT={v:?} is not a text backend of this build ({})",
            [
                #[cfg(any(target_os = "macos", target_os = "ios"))]
                "coretext",
                #[cfg(feature = "text-harfrust")]
                "harfrust",
            ]
            .join(" or ")
        )),
    }
}

pub(crate) fn inherit(host: &lapis_host::session::WindowHostEndpoint) {
    if let Some(e) = crate::a11y::ui().engine.get() {
        let _ = host.ui::<crate::a11y::SessionUi>().engine.set(*e);
    }
}

/// The backend of this session (reads LITH_UI_TEXT on first call; an invalid value falls back to the default, Display::parse having already reported it).
pub fn engine() -> Engine {
    *crate::a11y::ui().engine.get_or_init(|| parse(std::env::var("LITH_UI_TEXT").ok().as_deref()).unwrap_or_else(|_| default_engine()))
}

/// Choose the backend before first use (tests and embedders, like LITH_UI_TEXT); false (unchanged) when already decided.
pub fn select(e: Engine) -> bool {
    crate::a11y::ui().engine.set(e).is_ok() || engine() == e
}

pub fn name() -> &'static str {
    engine().name()
}

/// Whether the backend can produce text: harfrust looks up the default faces in layout order (the app's own sans or system fonts); CoreText always can.
/// Asked once at session start (start_side in lib.rs); if not, the platform renderer's text falls back to embedded lith-sans with the reason, instead of drawing blanks.
pub fn usable() -> bool {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => true,
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => {
            use crate::ui::platform_text::{Backend, SystemFonts};
            SystemFonts.font(400) != 0
        }
    }
}

/// Empty family = system UI font, "ui-monospace" = system monospace; weight 100..900; numeric: see tree::NUMERIC_FACE_SHIFT. 0 = failure.
pub fn font(family: &str, weight: u32, italic: bool, numeric: u32) -> u32 {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => crate::platform::text::font(family, weight, italic, numeric),
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.font(family, weight, italic, numeric)),
    }
}

/// An app-provided font (called by crate::font_assets): face `index` in the decompressed font data → font id (0 = failure). The face is already chosen by the CSS rules:
/// `wght` is the weight axis of a variable font, `synth_italic` / `synth_bold` the italic / bold to synthesize; `weight` / `italic` are the request itself (harfrust uses them to pick
/// faces of fallback fonts); `mono`: characters missing from the main face fall back to the system monospace font (otherwise the system UI font).
#[allow(clippy::too_many_arguments)]
pub fn font_data(data: &std::sync::Arc<Vec<u8>>, index: u32, wght: Option<f32>, synth_italic: bool, synth_bold: bool, weight: u32, italic: bool, numeric: u32, mono: bool) -> u32 {
    let _ = (weight, italic, mono);
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => {
            // CoreText's fallback follows its own cascade list (system fonts, CJK / emoji added automatically).
            let synth = if synth_italic { lapis_host::text_font::SYNTH_ITALIC } else { 0 } | if synth_bold { lapis_host::text_font::SYNTH_BOLD } else { 0 };
            lapis_host::text_font::font_from_data(data, index, wght, synth, numeric)
        }
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.font_data(data, index, wght, synth_italic, synth_bold, weight, italic, numeric, mono)),
    }
}

/// UTF-16 shaping: a cluster's width is on its first code unit; the other units have width 0 and glyph u32::MAX (as apple_text.rs). width < 0 means failure.
pub fn shape_units(font: u32, size: f64, units: &[u16]) -> Shaped {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => {
            let s = crate::platform::text::shape_units(font, size, units);
            Shaped { width: s.width, adv: s.adv, glyph: s.glyph, face: s.face }
        }
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.shape(font, size, units)),
    }
}

/// [ascent, descent, leading] (points, descent positive).
pub fn metrics(font: u32, size: f64) -> Option<[f64; 3]> {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => crate::platform::text::metrics(font, size),
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.metrics(font, size)),
    }
}

/// Mono glyph: size is the point size, scale device pixels per point, sub the subpixel step (0..3, x shifted right by sub/4 device pixel), level the stroke emboldening step (0..4).
/// None for a wrong face; a blank glyph is a 0 × 0 bitmap.
pub fn raster(face: u32, glyph: u32, size: f64, scale: f64, sub: u32, level: u32) -> Option<Bitmap> {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => crate::platform::text::raster(face, glyph, size, scale, sub, level).map(|b| Bitmap { w: b.w, h: b.h, left: b.left, top: b.top, px: b.px }),
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.raster(face, glyph, size, scale, sub, level)),
    }
}

/// Color glyph (emoji): premultiplied RGBA8.
pub fn raster_color(face: u32, glyph: u32, size: f64, scale: f64) -> Option<Bitmap> {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => crate::platform::text::raster_color(face, glyph, size, scale).map(|b| Bitmap { w: b.w, h: b.h, left: b.left, top: b.top, px: b.px }),
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.raster_color(face, glyph, size, scale)),
    }
}

/// Whether the face is a color font.
pub fn face_is_color(face: u32) -> bool {
    match engine() {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        Engine::CoreText => crate::platform::text::face_is_color(face),
        #[cfg(feature = "text-harfrust")]
        Engine::Harfrust => crate::text_harfrust::global(|e| e.face_is_color(face)),
    }
}

/// Foreground color (0xRRGGBBAA) → stroke emboldening step (ported from GPUI glyph_dilation_for_color: brightness × 4 rounded, 0..4; light text is emboldened much more).
pub fn stem_level(color: u32) -> u32 {
    let r = ((color >> 24) & 255) as f64 / 255.0;
    let g = ((color >> 16) & 255) as f64 / 255.0;
    let b = ((color >> 8) & 255) as f64 / 255.0;
    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    ((4.0 * lum + 0.5).floor() as i32).clamp(0, 4) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_text_backend() {
        assert_eq!(parse(None).unwrap(), default_engine());
        assert_eq!(parse(Some("")).unwrap(), default_engine());
        assert!(parse(Some("freetype")).unwrap_err().contains("LITH_UI_TEXT=\"freetype\""));
        #[cfg(feature = "text-harfrust")]
        assert_eq!(parse(Some("harfrust")).unwrap(), Engine::Harfrust);
        #[cfg(not(feature = "text-harfrust"))]
        assert!(parse(Some("harfrust")).is_err());
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        assert_eq!(parse(Some("coretext")).unwrap(), Engine::CoreText);
        assert_eq!(stem_level(0x000000ff), 0);
        assert_eq!(stem_level(0xffffffff), 4);
    }
}
