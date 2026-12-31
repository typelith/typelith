#![allow(dead_code)]
use std::{env, fs, path::PathBuf};
mod c_header;
mod manifest;
mod manifest_asm;
mod abi {
    use super::manifest::{Entry, Arg};
    macro_rules! abi_metadata {
        ($domain:ident, $rows:expr) => { pub const $domain: &[Entry] = $rows; };
    }
    include!("src/types.rs");
    include!("src/abi.gen.rs");
    include!("src/entries.rs");
    include!("src/jit.rs");
}
include!("artifacts.rs");
fn main() {
    // The host models AAPCS32 from AbiSpec. Target rustc hashes its own
    // reflected C layouts below, including the enum and wrapper fields.
    let width = env::var("CARGO_CFG_TARGET_POINTER_WIDTH").unwrap();
    let rows = match width.as_str() {
        "64" => abi::ABI_LAYOUTS,
        "32" => abi::ARM32_LAYOUTS,
        _ => panic!("unsupported target pointer width {width}"),
    };
    assert_eq!(
        std::mem::size_of::<usize>(),
        8,
        "lith-abi build host must be 64-bit"
    );
    println!("cargo:rerun-if-changed=src");
    let hash = abi::hash_layouts(rows);
    let text = format!(
        r#"
pub const LAYOUT_HASH: u64 = calculate_layout_hash();
pub const LAYOUT_SYMBOL: &str = "lith_layout_v{hash:016x}";
const _: () = assert!(LAYOUT_HASH == {hash}, "build host and target ABI layouts disagree");
// The ABI crate stays symbol-free; only the runtime invokes this macro.
#[doc(hidden)]
#[macro_export]
macro_rules! define_layout_version {{
    () => {{
        #[export_name = "lith_layout_v{hash:016x}"]
        pub static LITH_LAYOUT_VERSION: u8 = 0;
    }};
}}
extern "C" {{
    #[link_name = "lith_layout_v{hash:016x}"]
    pub static lith_layout_version: u8;
}}
"#
    );
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("version.rs"), text).unwrap();
    let abi = manifest::generate(hash);
    fs::write(out.join("abi.json"), &abi).unwrap();
    println!("cargo:rerun-if-changed=include");
    println!("cargo:rerun-if-changed=c_header.rs");
    // Only for 64-bit targets: the host has the values of those
    if width == "64" {
        fs::write(out.join("lith.h"), c_header::generate(hash)).unwrap();
        println!("cargo:include={}", out.display());
    }
    // The compiler's own copy: driver/project/prefix.ts refuses a runtime archive with another layout.
    let expected = format!(
        "// Written by lith-abi/build.rs; tests/manifest.rs says how to refresh it.\n\
         export const LAYOUT_HASH = {{ 32: \"{:016x}\", 64: \"{:016x}\" }} as const;\n",
        abi::hash_layouts(abi::ARM32_LAYOUTS),
        abi::hash_layouts(abi::ABI_LAYOUTS)
    );
    fs::write(out.join("layout-hash.gen.ts"), expected).unwrap();
    // In the crate `typelith`: what the build script of a patched Tokio says. Without the patch, that Tokio has threads of its own.
    let tokio = env::var("DEP_TYPELITH_TOKIO_HOSTED").ok();
    if let Some(theirs) = &tokio {
        let ours = abi::TOKIO_HOST_VERSION.to_string();
        assert!(*theirs == ours, "the patched Tokio of this workspace has version {theirs} of the interface to the runtime, typelith {} needs {ours}. \
            Run `lith init --rust` again: it renews the patch", env::var("CARGO_PKG_VERSION").unwrap());
        println!("cargo:rustc-cfg=typelith_hosted");
    }
    let layout = layout_json(hash, &width, rows);
    fs::write(out.join("layout.json"), &layout).unwrap();
    // liblith.a: lith-runtime calls `manifest_runtime!()`, which writes this line into the manifest section of its object file.
    // The compiler reads the triple, rustc / LLVM versions and layout from there when reading the .a. lith-abi does not expand it itself (no symbols).
    fs::write(out.join("manifest.rs"), manifest_runtime(&layout, &abi) + &manifest_library(hash, tokio.is_some())).unwrap();
}

/// What `rustc -vV` says after `key`.
fn rustc_field(key: &str) -> String {
    println!("cargo:rerun-if-env-changed=RUSTC");
    let rustc = env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
    let vv = std::process::Command::new(&rustc)
        .arg("-vV")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    vv.lines().find_map(|l| l.strip_prefix(key)).unwrap_or("").trim().to_string()
}

/// `manifest_library!()`: one `{"k":"library",…}` line that says what a static library without the runtime was built for. The compiler
/// compares it with its own runtime before it links the two.
/// `tokioHosted`: its Tokio has no threads, those of the runtime carry it.
fn manifest_library(hash: u64, tokio_hosted: bool) -> String {
    let row = format!(
        "{{\"k\":\"library\",\"version\":{:?},\"triple\":{:?},\"rustc\":{:?},\"layoutHash\":\"{hash:016x}\",\"tokioHosted\":{tokio_hosted}}}\n",
        env::var("CARGO_PKG_VERSION").unwrap(),
        env::var("TARGET").unwrap(),
        rustc_field("release: "),
    );
    section_macro("manifest_library", &row)
}

/// `manifest_runtime!()`: one `{"k":"runtime",…}` line
fn manifest_runtime(layout: &str, abi: &str) -> String {
    let compact: String = layout.lines().map(str::trim).collect();
    println!("cargo:rerun-if-changed=entries-escape.txt");
    println!("cargo:rerun-if-changed=manifest.rs");
    let (cpu, features) = cpu_baseline();
    let row = format!(
        "{{\"k\":\"runtime\",\"triple\":{:?},\"rustc\":{:?},\"llvm\":{:?},\"cpu\":{},\"features\":{},\"layout\":{compact},\"abi\":{abi}}}\n",
        env::var("TARGET").unwrap(),
        rustc_field("release: "),
        rustc_field("LLVM version: "),
        cpu.as_deref().map_or("null".to_string(), json_string),
        json_string(&features),
    );
    section_macro("manifest_runtime", &row)
}

/// A macro that writes `row` into the manifest section (like lith-macros' asm(): ELF `.lith_manifest` ("e" = SHF_EXCLUDE),
/// Mach-O `__LITH,__manifest` (debug attribute), COFF .lith_m (LNK_REMOVE); the linker does not put it into the program)
fn section_macro(name: &str, row: &str) -> String {
    let mut esc = String::new();
    for b in row.bytes() {
        match b {
            b'"' => esc.push_str("\\\""),
            b'\\' => esc.push_str("\\\\"),
            0x20..=0x7e => esc.push(b as char),
            _ => esc.push_str(&format!("\\{:03o}", b)),
        }
    }
    println!("cargo:rerun-if-changed=manifest_asm.rs");
    let (elf, macho, coff) = manifest_asm::sections(&esc);
    format!(
        "#[doc(hidden)]\n#[macro_export]\nmacro_rules! {name} {{\n    () => {{\n        \
         #[cfg(not(any(target_os = \"macos\", target_os = \"ios\", windows)))]\n        ::core::arch::global_asm!({elf:?}, options(raw));\n        \
         #[cfg(any(target_os = \"macos\", target_os = \"ios\"))]\n        ::core::arch::global_asm!({macho:?}, options(raw));\n        #[cfg(windows)]\n        ::core::arch::global_asm!({coff:?}, options(raw));\n    }};\n}}\n"
    )
}

/// JSON string literal (manifest lines are JSON; Rust's `{:?}` does not write control characters as JSON does)
fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The `-C target-cpu` and `-C target-feature` this build gives the target (CARGO_ENCODED_RUSTFLAGS: cargo gives build scripts the target's rustflags, i.e.
/// that line of liblith.toml; a later cpu overrides an earlier one, features concatenate, as in rustc). (None, "") when not given: rustc's default.
fn cpu_baseline() -> (Option<String>, String) {
    println!("cargo:rerun-if-env-changed=CARGO_ENCODED_RUSTFLAGS");
    let flags = env::var("CARGO_ENCODED_RUSTFLAGS").unwrap_or_default();
    let args: Vec<&str> = flags.split('\x1f').filter(|a| !a.is_empty()).collect();
    let mut codegen: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if a == "-C" || a == "--codegen" {
            if let Some(v) = args.get(i + 1) {
                codegen.push(v);
            }
            i += 2;
            continue;
        }
        if let Some(v) = a.strip_prefix("--codegen=").or_else(|| a.strip_prefix("-C")) {
            codegen.push(v);
        }
        i += 1;
    }
    let mut cpu = None;
    let mut features: Vec<String> = Vec::new();
    for c in codegen {
        if let Some(v) = c.strip_prefix("target-cpu=") {
            cpu = Some(v.to_string());
        } else if let Some(v) = c.strip_prefix("target-feature=") {
            features.extend(v.split(',').filter(|f| !f.is_empty()).map(str::to_string));
        }
    }
    (cpu, features.join(","))
}
