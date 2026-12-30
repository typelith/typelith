#[path = "../inspect-cfg.rs"]
mod inspect_cfg;

fn main() {
    inspect_cfg::main();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=file_protection.m");
        cc::Build::new().file("file_protection.m").flag("-fobjc-arc").compile("lith_file_protection");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    println!("cargo:rerun-if-changed=empty.c");
    cc::Build::new().file("empty.c").compile("lith_empty_assets");
}
