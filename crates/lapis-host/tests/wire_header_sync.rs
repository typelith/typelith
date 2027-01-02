//! The generated headers (`node tools/gen.mjs --only lapis-wire`) compile together with `native/apple_vk.h` as strict C11.

use std::path::{Path, PathBuf};
use std::process::Command;

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn headers_compile_as_strict_c11() {
    // Compile a strict C11 translation unit including both `lith_wire.gen.h`, `apple_vk.h`, and `keys.h`.
    let clang: PathBuf = match std::env::var_os("LITH_LLVM") {
        Some(dir) => Path::new(&dir).join("clang"),
        None => PathBuf::from("clang"),
    };
    if Command::new(&clang).arg("--version").output().is_err() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("lapis-host-wire-sync-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let probe = dir.join("probe.c");
    std::fs::write(
        &probe,
        r#"
#include "lith_wire.gen.h"
#include "apple_vk.h"
#include "keys.h"
#include "metrics.h"
_Static_assert(K_MENU == K_ENTER + 41, "K_MENU matches ContextMenu index");
_Static_assert(LITH_APPKIT_FN_KEY_MIN == 0xF700 && LITH_APPKIT_FN_KEY_MAX == 0xF8FF, "AppKit PUA");
_Static_assert(KEY_PLATFORM == 0x100 && KEY_ASK == 0x200 && KEY_COMPOSING == 0x400 && KEY_DEFAULT_ONLY == 0x800, "key flags");
int lith_wire_probe(void) {
    LithViewMetrics m = { .titleBarLeft = 72.0f, .titleBarHeight = 28.0f };
    return (int)m.titleBarLeft + IN_BARRIER + LITH_BARRIER_CONTEXT_MENU + kVK_ContextualMenu;
}
"#,
    )
    .unwrap();
    let status = Command::new(&clang)
        .args(["-std=c11", "-Wall", "-Wextra", "-Werror", "-c"])
        .arg("-I")
        .arg(manifest_dir().join("native"))
        .arg(&probe)
        .arg("-o")
        .arg(dir.join("probe.o"))
        .status()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(status.success(), "clang C11 compilation of lith_wire.gen.h + apple_vk.h failed");
}
