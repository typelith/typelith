fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native");
        println!("cargo:rerun-if-changed=../lapis-host/include/external_texture.h");
        cc::Build::new()
            .compiler("clang")
            .flag("-mmacosx-version-min=14.0")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag_if_supported("-fno-objc-msgsend-class-selector-stubs")
            .include("../lapis-host/include")
            .file("native/camera.m")
            .compile("lapis_camera");
        // AVFoundation itself comes from the package's Swift module.
        println!("cargo:rustc-link-lib=framework=CoreMedia");
    }
}
