// The build script, or a part of it, of each crate that reads cfg(lith_inspect): the inspector is compiled in when LITH_INSPECT=1.
// A cfg and not a Cargo feature, and set here and not in RUSTFLAGS: a feature changes the symbol names of every crate above the one
// that has it, and flags for the whole build compile every other crate a second time.
pub fn main() {
    println!("cargo::rerun-if-env-changed=LITH_INSPECT");
    // Known only here: a crate that reads the cfg without this script does not compile, instead of leaving its inspector code out
    println!("cargo::rustc-check-cfg=cfg(lith_inspect)");
    if std::env::var_os("LITH_INSPECT").is_some_and(|value| value == "1") {
        println!("cargo::rustc-cfg=lith_inspect");
    }
}
