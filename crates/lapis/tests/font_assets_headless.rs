//! With no OS fonts, an app's theme can supply the default sans face.
#![cfg(feature = "text-harfrust")]
#[cfg(feature = "rt")]
use {lith_core_test_program as _, lith_runtime as _};
use lapis::{font_assets, systext, text_harfrust};

#[test]
fn bundled_sans_enables_platform_text_without_system_fonts() {
    assert!(systext::select(systext::Engine::Harfrust));
    assert!(text_harfrust::install(text_harfrust::Engine::with_fonts(Vec::new(), None, &[])));
    assert!(!systext::usable());
    font_assets::register_bytes("app.ttf", include_bytes!("fixtures/fonts/AppSans-Regular.ttf")).unwrap();
    let spec = r#"[{"id":0,"faces":[{"path":"app.ttf","weight":400}]}]"#;
    for (id, family) in font_assets::parse_families(spec).unwrap() {
        font_assets::define(id, family);
    }
    assert!(systext::usable());
    let face = font_assets::font(0, 400, false, 0).unwrap();
    let run = systext::shape_units(face, 20.0, &"Hi".encode_utf16().collect::<Vec<_>>());
    assert!((run.width - 20.0).abs() < 0.01);
}
