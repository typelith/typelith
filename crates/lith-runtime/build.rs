use std::{env, fs, path::PathBuf};

#[path = "../inspect-cfg.rs"]
mod inspect_cfg;

/// Emit the immutable runtime rows for the MacroWorker JIT from the ABI entry declarations.
fn main() {
    inspect_cfg::main();
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let abi_src = manifest_dir.join("../lith-abi/src");
    let entries_path = abi_src.join("entries.rs");
    let jit_path = abi_src.join("jit.rs");
    println!("cargo:rerun-if-changed={}", entries_path.display());
    println!("cargo:rerun-if-changed={}", jit_path.display());

    let mut names: Vec<String> = Vec::new();
    for path in [&entries_path, &jit_path] {
        let text = fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("lith-runtime build.rs: reading {}: {e}", path.display()));
        for line in text.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("//") {
                continue;
            }
            let Some(at) = line.find("= fn lithrt_") else {
                continue;
            };
            let rest = &line[at + 5..];
            let end = rest.find('(').expect("lith-runtime build.rs: missing '(' after lithrt_ name");
            names.push(rest[..end].to_string());
        }
    }
    names.push("lithrt_main".to_string());
    names.sort();
    names.dedup();

    let mut rows: Vec<String> = Vec::with_capacity(names.len() + 1);
    for n in &names {
        let address = if n == "lithrt_main" {
            "crate::isolate::entry_ffi::lith_main as *const u8".to_string()
        } else {
            format!("lith_abi::{n} as *const u8")
        };
        rows.push(format!(
            "    lith_abi::RuntimeSymbol {{ name: b\"{n}\".as_ptr(), name_len: {}, address: {address} }},",
            n.len()
        ));
    }
    rows.push(
        "    lith_abi::RuntimeSymbol { name: lith_abi::LAYOUT_SYMBOL.as_ptr(), name_len: lith_abi::LAYOUT_SYMBOL.len() as u64, address: ::core::ptr::addr_of!(lith_abi::lith_layout_version) },"
            .to_string(),
    );

    let out_text = format!(
        "static RUNTIME_SYMBOL_ROWS: [lith_abi::RuntimeSymbol; {}] = [\n{}\n];\n",
        rows.len(),
        rows.join("\n"),
    );

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("runtime_symbols.rs"), out_text).unwrap();

    // tests/napi.rs dlopens real Node-API addons, which resolve `napi_*` against the test executable: export exactly the
    // generated list (lith-core/src/napi/exports). Test binaries only.
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        let list = manifest_dir.join("../lith-core/src/napi/exports/napi.elf.list");
        let list = list.canonicalize().unwrap_or(list);
        println!("cargo:rerun-if-changed={}", list.display());
        println!("cargo:rustc-link-arg-tests=-Wl,--dynamic-list={}", list.display());
    }
}
