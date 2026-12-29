//! With the rustflags and [env] of crates/lith-prebuild/liblith.toml given to cc-rs, the C members really compile.
//!
//! Every triple's rustflags carry `-C embed-bitcode=yes` (the compiler takes #[inlinable] bodies from the members' embedded bitcode, iOS too). cc-rs inherits
//! rustflags by default and translates it to `-fembed-bitcode=all` with clang, and clang rejects it together with `-ffunction-sections` / `-fdata-sections`, which
//! zstd-sys and ring pass. So this calls cc-rs itself with the environment cargo gives build scripts (the target's CARGO_ENCODED_RUSTFLAGS plus liblith.toml's [env])
//! and compiles a C file with those two flags with clang: it compiles with the correct configuration, and fails for iOS with the bitcode-disabling [env] lines removed (proving the test sees the conflict).
//! Only object files are compiled, nothing is linked, so Linux needs no Apple SDK (SDKROOT points to an empty directory and the probe file has no #include).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const CLANG_TARGETS: &[&str] = &["aarch64-apple-darwin", "aarch64-apple-ios", "aarch64-apple-ios-sim", "aarch64-linux-android"];
/// cc-rs forwards `-fembed-bitcode=all` only when its probe compiles. Its default flags outside iOS include `-ffunction-sections`, so the probe fails and the flag is not forwarded
/// (cc-rs warns "Inherited flag … is not supported"); iOS default flags lack it, so the probe passes and the conflict waits until zstd-sys / ring add their flags.
const IOS_TARGETS: &[&str] = &["aarch64-apple-ios", "aarch64-apple-ios-sim"];

struct Config {
    rustflags: BTreeMap<String, Vec<String>>,
    env: Vec<(String, String)>,
}

fn quoted(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(start) = rest.find('"') {
        let tail = &rest[start + 1..];
        let end = tail.find('"').expect("unterminated string in liblith.toml");
        out.push(tail[..end].to_string());
        rest = &tail[end + 1..];
    }
    out
}

/// liblith.toml uses only `[target.<t>] rustflags = [..]` and `[env] KEY = "v"`; other forms (tables, multi-line arrays) are an error here, not silently skipped.
fn read_config() -> Config {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../lith-prebuild/liblith.toml");
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut rustflags = BTreeMap::new();
    let mut env = Vec::new();
    let mut section = String::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            section = line.trim_matches(|c| c == '[' || c == ']').to_string();
            continue;
        }
        let (key, value) = line.split_once('=').unwrap_or_else(|| panic!("unexpected line in liblith.toml: {line}"));
        let (key, value) = (key.trim().trim_matches('"').to_string(), value.trim());
        if let Some(triple) = section.strip_prefix("target.") {
            assert_eq!(key, "rustflags", "[{section}]");
            assert!(value.starts_with('[') && value.ends_with(']'), "[{section}] rustflags must be a one-line array");
            rustflags.insert(triple.to_string(), quoted(value));
        } else if section == "env" {
            assert!(value.starts_with('"') && value.ends_with('"'), "[env] {key} must be a plain string");
            env.push((key, quoted(value).remove(0)));
        }
    }
    Config { rustflags, env }
}

fn tool(name: &str) -> PathBuf {
    let Some(dir) = std::env::var_os("LITH_LLVM") else { return PathBuf::from(name) };
    let tool = Path::new(&dir).join(name);
    // The nix cc-wrapper of x86-64 adds -mtls-dialect, which clang refuses for Apple targets: take the compiler it wraps.
    let wrapped = std::fs::canonicalize(&tool).ok().and_then(|p| std::fs::read_to_string(p.parent()?.parent()?.join("nix-support/orig-cc")).ok());
    wrapped.map(|cc| Path::new(cc.trim()).join("bin").join(name)).filter(|p| p.exists()).unwrap_or(tool)
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lapis-host-cc-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("sdk")).unwrap();
    std::fs::write(dir.join("probe.c"), "int lith_probe(void) { return 1; }\n").unwrap();
    dir
}

/// The variables cc-rs reads in the environment cargo gives a `--target <triple>` build script; [env] keys in `drop_env` are withheld (negative control).
fn compile(config: &Config, triple: &str, drop_env: &[&str]) -> Result<String, String> {
    let dir = scratch(&format!("{triple}-{}", drop_env.len()));
    let flags = config.rustflags.get(triple).unwrap_or_else(|| panic!("liblith.toml has no [target.{triple}]"));
    let mut vars: Vec<(String, String)> = std::env::vars().filter(|(k, _)| !k.contains("FLAGS") && !k.starts_with("CARGO_")).collect();
    for (k, v) in &config.env {
        if !drop_env.contains(&k.as_str()) {
            vars.push((k.clone(), v.clone()));
        }
    }
    vars.extend([
        ("TARGET".into(), triple.into()),
        ("HOST".into(), "x86_64-unknown-linux-gnu".into()),
        ("OPT_LEVEL".into(), "3".into()),
        ("DEBUG".into(), "false".into()),
        ("PROFILE".into(), "release".into()),
        ("OUT_DIR".into(), dir.join("out").display().to_string()),
        ("SDKROOT".into(), dir.join("sdk").display().to_string()),
        ("CARGO_ENCODED_RUSTFLAGS".into(), flags.join("\x1f")),
        // The nix cc-wrapper warns on stderr on a foreign --target; cc-rs's flag probe needs an empty stderr, else it treats the flag as unsupported and does not forward the bitcode flag,
        // and the conflict cannot be reproduced (Debian's LITH_LLVM is such a wrapper). Other compilers do not read this variable.
        ("NIX_CC_WRAPPER_SUPPRESS_TARGET_WARNING".into(), "1".into()),
    ]);
    std::fs::create_dir_all(dir.join("out")).unwrap();
    let mut build = cc::Build::new();
    build
        .set_envs_snapshot(vars)
        .compiler(tool("clang"))
        .file(dir.join("probe.c"))
        // Same as the build.rs of zstd-sys / ring
        .flag("-ffunction-sections")
        .flag("-fdata-sections")
        .cargo_metadata(false)
        .cargo_warnings(false)
        .emit_rerun_if_env_changed(false);
    let args = build.try_get_compiler().map(|t| format!("{:?}", t.args())).unwrap_or_else(|e| e.to_string());
    let result = build.try_compile_intermediates().map(|_| ()).map_err(|e| e.to_string());
    let _ = std::fs::remove_dir_all(&dir);
    result.map(|()| args.clone()).map_err(|e| format!("{e}\ncompiler args: {args}"))
}

#[test]
fn every_archive_keeps_rustc_inline_bitcode() {
    let config = read_config();
    assert!(!config.rustflags.is_empty());
    for (triple, flags) in &config.rustflags {
        assert!(
            flags.windows(2).any(|w| w[0] == "-C" && w[1] == "embed-bitcode=yes"),
            "[target.{triple}] must embed rustc bitcode (the compiler reads #[inlinable] bodies from it): {flags:?}"
        );
    }
}

#[test]
fn clang_targets_compile_sectioned_c_with_inherited_rustflags() {
    let config = read_config();
    for triple in CLANG_TARGETS {
        compile(&config, triple, &[]).unwrap_or_else(|e| panic!("{triple}: cc-rs + liblith.toml failed: {e}"));
    }
}

#[test]
fn without_the_env_override_cc_rs_reproduces_the_ios_clash() {
    let config = read_config();
    for triple in IOS_TARGETS {
        let keys: Vec<&str> = config.env.iter().map(|(k, _)| k.as_str()).filter(|k| k.ends_with(triple) && k.contains("FLAGS")).collect();
        assert!(!keys.is_empty(), "liblith.toml [env] has no C flags for {triple}");
        let err = match compile(&config, triple, &keys) {
            Ok(args) => panic!("{triple}: expected -fembed-bitcode to clash without {keys:?}; cc-rs passed {args}"),
            Err(e) => e,
        };
        assert!(err.contains("embed-bitcode"), "{triple}: unexpected failure: {err}");
    }
}
