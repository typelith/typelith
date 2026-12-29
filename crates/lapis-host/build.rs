use std::env;

fn main() {
    let target = env::var("TARGET").unwrap();
    if env::var("CARGO_CFG_TARGET_VENDOR").as_deref() != Ok("apple") {
        return;
    }
    let (triple, ui) = match target.as_str() {
        "aarch64-apple-ios" => ("arm64-apple-ios17.0", "UIKit"),
        "aarch64-apple-ios-sim" => ("arm64-apple-ios17.0-simulator", "UIKit"),
        "aarch64-apple-darwin" => ("arm64-apple-macosx14.0", "AppKit"),
        "x86_64-apple-darwin" => ("x86_64-apple-macosx14.0", "AppKit"),
        _ => return,
    };
    println!("cargo:rerun-if-changed=native");
    println!("cargo:rerun-if-changed=include");
    println!("cargo:rerun-if-changed=../lapis-gpu/native/metal_surface.h");
    let mut b = cc::Build::new();
    b.compiler("clang")
        .flag("-target")
        .flag(triple)
        .flag("-std=c11")
        .flag("-fobjc-arc")
        .flag("-fblocks")
        .flag_if_supported("-fno-objc-msgsend-class-selector-stubs")
        .include("include")
        .file("native/darwin_presenter.m")
        .file("native/text_macos.m");
    b.file("native/external_texture.m");
    if ui == "AppKit" && env::var_os("CARGO_FEATURE_OS_TESTER").is_some() {
        b.define("LITH_OS_TESTER", None).file("native/os_tester_macos.m");
    }
    if ui == "AppKit" {
        b.file("native/clipboard_macos.m");
    }
    if env::var_os("CARGO_FEATURE_LAPIS_PLATFORM").is_some() {
        b.define("LITH_LAPIS_PLATFORM", None).file("native/surface_effect.m");
        // The macOS test probes (native/macos_test_probes.inc.m): the `test-probes` feature only.
        b.define("LITH_UI_TEST_PROBES", if env::var_os("CARGO_FEATURE_TEST_PROBES").is_some() { "1" } else { "0" });

        if ui == "AppKit" {
            b.file("native/macos.m").file("native/launcher.m");
            println!("cargo:rustc-link-lib=framework=Carbon");
        } else {
            println!("cargo:rustc-link-lib=framework=GameController");
            b.file("native/ios.m")
                .file("native/ios_platform_view.m")
                .file("native/ios_accessibility.m")
                .file("native/ios_text_input.m")
                .file("native/ios_keyboard.m")
                .file("native/ios_edit_view.m");
        }
    }
    b.compile("lapis_host");
    for name in [
        ui,
        "Foundation",
        "CoreFoundation",
        "CoreText",
        "CoreGraphics",
        "CoreVideo",
        "IOSurface",
        "Metal",
        "QuartzCore",
    ] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
    println!("cargo:rustc-link-lib=objc");
}
