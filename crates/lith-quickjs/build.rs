//! Fetches QuickJS at a pinned commit and compiles it together with native/quickjs_module.c.
use std::{env, fs, path::Path, process::Command};

const COMMIT: &str = "1be9d97be830a174ac53ff64fa3d819d264c62df"; // quickjs-ng v0.19.0
const VERSION: &str = "v0.19.0";

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=native");
    println!("cargo:rerun-if-env-changed=LITH_QUICKJS_REPO");
    let out = env::var("OUT_DIR").unwrap();
    let source = Path::new(&out).join(COMMIT);
    if !source.join("complete").exists() {
        fetch(&source);
    }
    let license = fs::read_to_string(source.join("LICENSE")).unwrap();
    fs::write(Path::new(&out).join("LICENSES-quickjs.txt"), format!("==== QuickJS {VERSION}\n{license}")).unwrap();

    let mut build = cc::Build::new();
    build.std("c11").define("_GNU_SOURCE", None).include(&source).warnings(false);
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        build.define("WIN32_LEAN_AND_MEAN", None).define("_WIN32_WINNT", "0x0601").flag_if_supported("/experimental:c11atomics");
    }
    for file in ["quickjs.c", "libregexp.c", "libunicode.c", "dtoa.c"] {
        build.file(source.join(file));
    }
    build.file("native/quickjs_module.c").compile("lith_quickjs");
}

/// A commit names its content, so nothing else has to be verified.
fn fetch(source: &Path) {
    let repository = env::var("LITH_QUICKJS_REPO").unwrap_or_else(|_| "https://github.com/quickjs-ng/quickjs".into());
    let _ = fs::remove_dir_all(source);
    fs::create_dir_all(source).unwrap();
    for args in [&["init", "-q"][..], &["fetch", "-q", "--depth", "1", &repository, COMMIT], &["checkout", "-q", "FETCH_HEAD"]] {
        let status = Command::new("git").arg("-C").arg(source).args(args).status().expect("git is needed to fetch QuickJS");
        assert!(status.success(), "git {} failed: QuickJS comes from {repository} (LITH_QUICKJS_REPO names another one)", args[0]);
    }
    fs::write(source.join("complete"), "").unwrap();
}
