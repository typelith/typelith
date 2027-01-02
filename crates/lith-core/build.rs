fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=file_protection.m");
        cc::Build::new().file("file_protection.m").flag("-fobjc-arc").compile("lith_file_protection");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=main_thread.m");
        println!("cargo:rerun-if-changed=include/lith_main.h");
        let mut build = cc::Build::new();
        if cfg!(feature = "main-host") {
            build.define("LITH_LAPIS", None);
        }
        build.file("main_thread.m").flag("-fobjc-arc").compile("lith_main_thread");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=objc");
    }
    println!("cargo:rerun-if-changed=empty.c");
    cc::Build::new().file("empty.c").compile("lith_empty_assets");
}
