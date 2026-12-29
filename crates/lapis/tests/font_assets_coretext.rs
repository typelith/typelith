//! Fonts shipped by the app are registered with CoreText from bytes, matched and drawn (common/font_render.rs)
#![cfg(any(target_os = "macos", target_os = "ios"))]
mod common {
    pub mod font_render;
}

#[test]
fn coretext_renders_imported_fonts() {
    common::font_render::renders_imported_fonts(lapis::systext::Engine::CoreText);
}

/// CR 2.2c: the CoreText font table grows; the 257th distinct face request is a font like the others (MAX_FONTS was 256).
#[test]
fn coretext_serves_more_than_256_distinct_faces() {
    let ids: Vec<u32> = (1..=300).map(|w| lapis::systext::font("", w, w % 2 == 0, 0)).collect();
    assert!(ids.iter().all(|&id| id != 0), "a face request failed: {:?}", ids.iter().position(|&id| id == 0));
    let distinct: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!(distinct.len(), ids.len());
}
