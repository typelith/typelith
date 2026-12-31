//! Compiles QuickJS, which `node tools/build/quickjs.mjs` fetches into out/quickjs, together with native/quickjs_module.c.
use std::{env, fs, path::Path};

#[path = "../lith-abi/native_rows.rs"]
mod native_rows;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=native");
    let out = env::var("OUT_DIR").unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../out/quickjs");
    println!("cargo:rerun-if-changed=UPSTREAM");
    println!("cargo:rerun-if-changed={}", source.join("UPSTREAM").display());
    let upstream = fs::read_to_string("UPSTREAM").unwrap();
    assert!(fs::read_to_string(source.join("UPSTREAM")).is_ok_and(|have| have == upstream), "out/quickjs is not the QuickJS of crates/lith-quickjs/UPSTREAM: run node tools/build/quickjs.mjs");
    let version = upstream.split(' ').next().unwrap();
    let license = fs::read_to_string(source.join("LICENSE")).unwrap();
    fs::write(Path::new(&out).join("LICENSES-quickjs.txt"), format!("==== QuickJS {version}\n{license}")).unwrap();

    println!("cargo:rerun-if-changed=../lith-abi/native_rows.rs");
    let abi = env::var("DEP_LITH_ABI_INCLUDE").expect("lith:quickjs needs a 64-bit target");
    let mut build = cc::Build::new();
    build.std("c11").define("_GNU_SOURCE", None).include(&source).include(&abi).warnings(false);
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        build.define("WIN32_LEAN_AND_MEAN", None).define("_WIN32_WINNT", "0x0601").flag_if_supported("/experimental:c11atomics").flag_if_supported("/Zc:preprocessor");
    }
    let rows = build.clone().define("LITH_MANIFEST", None).file("native/quickjs_module.c").expand();
    let rows = native_rows::source(&format!("lith:native:{}", env::var("CARGO_PKG_NAME").unwrap()), std::str::from_utf8(&rows).unwrap());
    fs::write(Path::new(&out).join("rows.rs"), rows).unwrap();
    for file in ["quickjs.c", "libregexp.c", "libunicode.c", "dtoa.c"] {
        build.file(source.join(file));
    }
    build.file("native/quickjs_module.c").compile("lith_quickjs");
}
