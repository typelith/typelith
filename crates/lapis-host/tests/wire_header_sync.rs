//! Verifies that `native/lith_wire.gen.h` is byte-for-byte in sync with `gen-wire.mjs`,
//! compiles cleanly alongside `native/apple_vk.h` as C11, and matches every Rust / style-table
//! constant across `lapis_host` and `lapis_edit` without drift.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn parse_u64(raw: &str) -> u64 {
    let s = raw.trim().trim_end_matches(['u', 'U']);
    if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        u64::from_str_radix(hex, 16).unwrap_or_else(|e| panic!("bad hex literal `{raw}`: {e}"))
    } else {
        s.parse::<u64>().unwrap_or_else(|e| panic!("bad decimal literal `{raw}`: {e}"))
    }
}

fn parse_wire_header(text: &str) -> BTreeMap<String, u64> {
    let mut map = BTreeMap::new();
    let mut in_enum = false;
    for (lineno, raw_line) in text.lines().enumerate() {
        let line = raw_line.split("//").next().unwrap_or("").trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line == "enum {" {
            assert!(!in_enum, "nested enum at line {}", lineno + 1);
            in_enum = true;
            continue;
        }
        if line == "};" {
            assert!(in_enum, "unmatched `}};` at line {}", lineno + 1);
            in_enum = false;
            continue;
        }
        assert!(in_enum, "unexpected top-level line {} in lith_wire.gen.h: {line}", lineno + 1);
        for item in line.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let (name, val) = item
                .split_once('=')
                .unwrap_or_else(|| panic!("enumerator `{item}` at line {} must carry an explicit `= value`", lineno + 1));
            let name = name.trim().to_string();
            let val = parse_u64(val);
            assert!(map.insert(name.clone(), val).is_none(), "duplicate constant `{name}` in lith_wire.gen.h");
        }
    }
    assert!(!in_enum, "unterminated enum in lith_wire.gen.h");
    map
}

fn parse_rust_u32_consts(path: &Path) -> BTreeMap<String, u32> {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut out = BTreeMap::new();
    for raw_line in text.lines() {
        let line = raw_line.split("//").next().unwrap_or("").trim();
        let Some((_, rest)) = line.split_once("const ") else { continue };
        let Some((name, rhs)) = rest.split_once(": u32 =") else { continue };
        let name = name.trim();
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            continue;
        }
        let Some(val_str) = rhs.trim().strip_suffix(';') else { continue };
        let val_str = val_str.trim();
        if val_str.starts_with("0x") || val_str.chars().all(|c| c.is_ascii_digit()) {
            out.insert(name.to_string(), parse_u64(val_str) as u32);
        }
    }
    out
}

fn parse_cursors_json(path: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let key = "\"cursors\":";
    let start = text.find(key).expect("missing `\"cursors\":` in style-fields.json") + key.len();
    let tail = &text[start..];
    let open = tail.find('[').expect("missing `[` after cursors") + 1;
    let close = tail[open..].find(']').expect("missing `]` after cursors") + open;
    tail[open..close]
        .split(',')
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn expected_sections() -> Vec<(&'static str, Vec<(&'static str, &'static str)>)> {
    vec![
        (
            "Platform input event kinds (lapis_host::IN_*, lapis_host::input::IN_GESTURE, app.ts)",
            vec![
                ("IN_MOVE", "16"),
                ("IN_DOWN", "17"),
                ("IN_UP", "18"),
                ("IN_WHEEL", "19"),
                ("IN_KEYDOWN", "20"),
                ("IN_KEYUP", "21"),
                ("IN_CANCEL", "23"),
                ("IN_BARRIER", "29"),
                ("IN_GESTURE", "30"),
                ("IN_CLOSE", "31"),
            ],
        ),
        (
            "Barrier query IDs (IN_BARRIER id parameter, app.ts)",
            vec![("LITH_BARRIER_DEFAULT", "0"), ("LITH_BARRIER_CONTEXT_MENU", "1")],
        ),
        (
            "Key modifier flags (lapis_host::keys, input.ts)",
            vec![
                ("LITH_MOD_SHIFT", "1"),
                ("LITH_MOD_CTRL", "2"),
                ("LITH_MOD_ALT", "4"),
                ("LITH_MOD_META", "8"),
            ],
        ),
        (
            "High-bit key dispatch flags in seq (lapis_host::edit_route / keys, input.ts)",
            vec![
                ("KEY_PLATFORM", "0x100"),
                ("KEY_ASK", "0x200"),
                ("KEY_COMPOSING", "0x400"),
                ("KEY_DEFAULT_ONLY", "0x800"),
                ("KEY_LET_GO", "0x1000"),
            ],
        ),
        (
            "Key attribute flags for lith_edit_route (lapis_host::text_edit)",
            vec![
                ("KF_PRINTABLE", "1"),
                ("KF_SHIFT", "2"),
                ("KF_NON_TEXT", "4"),
                ("KF_WORD", "8"),
                ("KF_SHORTCUT", "16"),
                ("KF_FN", "32"),
                ("KF_IME", "64"),
                ("KF_QUEUED", "128"),
            ],
        ),
        (
            "Key route outcomes and lith_edit_end_key results (lapis_host::text_edit, lapis_edit::surface)",
            vec![
                ("ROUTE_TS", "0"),
                ("ROUTE_IME", "1"),
                ("ROUTE_ASK_TS", "2"),
                ("ROUTE_COMMAND", "16"),
                ("ROUTE_COMMAND_COUNT", "6"),
                ("LITH_END_KEY_NONE", "0"),
                ("LITH_END_KEY_HANDLED", "1"),
                ("LITH_END_KEY_UNHANDLED", "2"),
            ],
        ),
        (
            "Edit menu state flags (lapis_edit::surface::MENU_*)",
            vec![
                ("MENU_CUT", "1"),
                ("MENU_COPY", "2"),
                ("MENU_PASTE", "4"),
                ("MENU_SELECT_ALL", "8"),
                ("MENU_FIELD", "16"),
                ("MENU_UNDO", "32"),
                ("MENU_REDO", "64"),
            ],
        ),
        (
            "IME marked-text clause styles (lapis_host::edit_ffi, lapis_edit::core::ClauseStyle)",
            vec![
                ("LITH_CLAUSE_RAW", "0"),
                ("LITH_CLAUSE_TARGET_CONVERTED", "1"),
                ("LITH_CLAUSE_CONVERTED", "2"),
            ],
        ),
        (
            "DOM mouse button indices (lapis_host::input::MouseButtons, app.ts)",
            vec![
                ("LITH_BTN_PRIMARY", "0"),
                ("LITH_BTN_AUXILIARY", "1"),
                ("LITH_BTN_SECONDARY", "2"),
                ("LITH_BTN_BACK", "3"),
                ("LITH_BTN_FORWARD", "4"),
                ("LITH_BTN_COUNT", "5"),
            ],
        ),
        (
            "Wheel stream phases (lapis::wire::WheelPhase, lapis::compositor::input)",
            vec![
                ("LITH_WHEEL_DISCRETE", "0"),
                ("LITH_WHEEL_BEGIN", "1"),
                ("LITH_WHEEL_UPDATE", "2"),
                ("LITH_WHEEL_END", "3"),
                ("LITH_WHEEL_MOMENTUM", "4"),
                ("LITH_WHEEL_MOMENTUM_END", "5"),
                ("LITH_WHEEL_CANCEL", "6"),
            ],
        ),
        (
            "Surface chrome flags and window open error codes (lapis_host::apple_window)",
            vec![
                ("LITH_CHROME_RESIZABLE", "1"),
                ("LITH_CHROME_TRANSPARENT_TITLEBAR", "2"),
                ("LITH_OPEN_ERR_NOT_MAIN_THREAD", "1"),
                ("LITH_OPEN_ERR_NO_METAL", "2"),
                ("LITH_OPEN_ERR_NO_DISPLAY", "3"),
                ("LITH_OPEN_ERR_WINDOW_ALLOC", "4"),
                ("LITH_OPEN_ERR_NO_METAL_LAYER", "5"),
                ("LITH_OPEN_ERR_EMPTY_SIZE", "6"),
                ("LITH_MAX_DRAWABLE_DIM", "16384"),
            ],
        ),
        (
            "OS-tester native ingress event tags (lapis_host::os_tester::INGRESS_*)",
            vec![
                ("LITH_INGRESS_MOUSE_DOWN", "1"),
                ("LITH_INGRESS_MOUSE_UP", "2"),
                ("LITH_INGRESS_MOUSE_MOVE", "3"),
                ("LITH_INGRESS_WHEEL_DISCRETE", "4"),
                ("LITH_INGRESS_WHEEL_TRACKPAD", "5"),
                ("LITH_INGRESS_MAGNIFY", "6"),
                ("LITH_INGRESS_KEY", "7"),
            ],
        ),
        (
            "CSS cursor indices (crates/lapis/style-fields.json cursors)",
            vec![
                ("LITH_CURSOR_AUTO", "0"),
                ("LITH_CURSOR_DEFAULT", "1"),
                ("LITH_CURSOR_POINTER", "2"),
                ("LITH_CURSOR_TEXT", "3"),
                ("LITH_CURSOR_MOVE", "4"),
                ("LITH_CURSOR_WAIT", "5"),
                ("LITH_CURSOR_HELP", "6"),
                ("LITH_CURSOR_NOT_ALLOWED", "7"),
                ("LITH_CURSOR_GRAB", "8"),
                ("LITH_CURSOR_GRABBING", "9"),
                ("LITH_CURSOR_CROSSHAIR", "10"),
                ("LITH_CURSOR_PROGRESS", "11"),
                ("LITH_CURSOR_NONE", "12"),
                ("LITH_CURSOR_CONTEXT_MENU", "13"),
                ("LITH_CURSOR_CELL", "14"),
                ("LITH_CURSOR_COPY", "15"),
                ("LITH_CURSOR_ALIAS", "16"),
                ("LITH_CURSOR_NO_DROP", "17"),
                ("LITH_CURSOR_ALL_SCROLL", "18"),
                ("LITH_CURSOR_COL_RESIZE", "19"),
                ("LITH_CURSOR_ROW_RESIZE", "20"),
                ("LITH_CURSOR_ZOOM_IN", "21"),
                ("LITH_CURSOR_ZOOM_OUT", "22"),
            ],
        ),
    ]
}

fn render_expected_header() -> String {
    let mut lines = vec![
        "// Generated by crates/lapis-host/gen-wire.mjs — DO NOT EDIT BY HAND.".to_string(),
        "#pragma once".to_string(),
        String::new(),
    ];
    for (i, (comment, entries)) in expected_sections().into_iter().enumerate() {
        if i > 0 {
            lines.pop();
            lines.push("};".to_string());
        }
        lines.push(format!("// {comment}"));
        lines.push("enum {".to_string());
        for (name, value) in entries {
            lines.push(format!("  {name} = {value},"));
        }
        lines.push("};".to_string());
    }
    lines.push(String::new());
    lines.join("\n")
}

#[test]
fn committed_wire_header_matches_generator_byte_for_byte() {
    let header_path = manifest_dir().join("native/lith_wire.gen.h");
    let committed = std::fs::read_to_string(&header_path)
        .unwrap_or_else(|e| panic!("missing {}: {e}", header_path.display()));
    assert_eq!(
        committed,
        render_expected_header(),
        "native/lith_wire.gen.h drifted from expected layout; regenerate with `node crates/lapis-host/gen-wire.mjs`"
    );

    // Also run `node gen-wire.mjs --stdout` when `node` is present on PATH.
    let script = manifest_dir().join("gen-wire.mjs");
    if let Ok(out) = Command::new("node").arg(&script).arg("--stdout").output() {
        assert!(
            out.status.success(),
            "node gen-wire.mjs --stdout failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let generated = String::from_utf8(out.stdout).expect("utf-8 output from gen-wire.mjs");
        assert_eq!(committed, generated, "gen-wire.mjs --stdout output differs from committed native/lith_wire.gen.h");
    }
}

#[test]
fn wire_header_constants_match_rust_and_style_tables() {
    use lapis_edit::surface::{
        MainEditState, MENU_COPY, MENU_CUT, MENU_FIELD, MENU_PASTE, MENU_REDO, MENU_SELECT_ALL, MENU_UNDO,
    };
    use lapis_host::input::IN_GESTURE;
    use lapis_host::text_edit::{
        COMMANDS, KEY_FN, KEY_IME_SOURCE, KEY_PRINTABLE, KEY_QUEUED, KEY_SHIFT, MOD_NON_TEXT,
        MOD_SHORTCUT, MOD_WORD, ROUTE_ASK_TS, ROUTE_COMMAND, ROUTE_IME, ROUTE_TS,
    };
    use lapis_host::{
        IN_BARRIER, IN_CANCEL, IN_CLOSE, IN_DOWN, IN_KEYDOWN, IN_KEYUP, IN_MOVE, IN_UP, IN_WHEEL,
    };

    let header_path = manifest_dir().join("native/lith_wire.gen.h");
    let text = std::fs::read_to_string(&header_path).unwrap();
    let c = parse_wire_header(&text);
    let get = |name: &str| -> u32 {
        *c.get(name).unwrap_or_else(|| panic!("missing `{name}` in lith_wire.gen.h")) as u32
    };

    // 1. Platform input event kinds.
    assert_eq!(get("IN_MOVE"), IN_MOVE);
    assert_eq!(get("IN_DOWN"), IN_DOWN);
    assert_eq!(get("IN_UP"), IN_UP);
    assert_eq!(get("IN_WHEEL"), IN_WHEEL);
    assert_eq!(get("IN_KEYDOWN"), IN_KEYDOWN);
    assert_eq!(get("IN_KEYUP"), IN_KEYUP);
    assert_eq!(get("IN_CANCEL"), IN_CANCEL);
    assert_eq!(get("IN_BARRIER"), IN_BARRIER);
    assert_eq!(get("IN_GESTURE"), IN_GESTURE);
    assert_eq!(get("IN_CLOSE"), IN_CLOSE);

    // 2. Barrier query IDs.
    assert_eq!(get("LITH_BARRIER_DEFAULT"), 0);
    assert_eq!(get("LITH_BARRIER_CONTEXT_MENU"), 1);

    // 3. Key attribute flags (`text_edit.rs`).
    assert_eq!(get("KF_PRINTABLE"), KEY_PRINTABLE);
    assert_eq!(get("KF_SHIFT"), KEY_SHIFT);
    assert_eq!(get("KF_NON_TEXT"), MOD_NON_TEXT);
    assert_eq!(get("KF_WORD"), MOD_WORD);
    assert_eq!(get("KF_SHORTCUT"), MOD_SHORTCUT);
    assert_eq!(get("KF_FN"), KEY_FN);
    assert_eq!(get("KF_IME"), KEY_IME_SOURCE);
    assert_eq!(get("KF_QUEUED"), KEY_QUEUED);

    // 4. Key route outcomes & end_key state machine.
    assert_eq!(get("ROUTE_TS"), ROUTE_TS);
    assert_eq!(get("ROUTE_IME"), ROUTE_IME);
    assert_eq!(get("ROUTE_ASK_TS"), ROUTE_ASK_TS);
    assert_eq!(get("ROUTE_COMMAND"), ROUTE_COMMAND);
    assert_eq!(get("ROUTE_COMMAND_COUNT"), COMMANDS.len() as u32);

    let mut edit = MainEditState::new();
    edit.begin_key();
    assert_eq!(edit.end_key(), get("LITH_END_KEY_NONE"));
    edit.begin_key();
    assert!(!edit.do_command("noop:", None));
    assert_eq!(edit.end_key(), get("LITH_END_KEY_UNHANDLED"));
    let sid = edit.platform.open(lapis_edit::EditCore::default());
    edit.activate(sid);
    edit.begin_key();
    edit.insert_text(&lapis_edit::utf16("a"), lapis_edit::surface::NS_NOT_FOUND, 0);
    assert_eq!(edit.end_key(), get("LITH_END_KEY_HANDLED"));

    // 5. Edit menu state flags (`lapis_edit::surface::MENU_*`).
    assert_eq!(get("MENU_CUT"), MENU_CUT);
    assert_eq!(get("MENU_COPY"), MENU_COPY);
    assert_eq!(get("MENU_PASTE"), MENU_PASTE);
    assert_eq!(get("MENU_SELECT_ALL"), MENU_SELECT_ALL);
    assert_eq!(get("MENU_FIELD"), MENU_FIELD);
    assert_eq!(get("MENU_UNDO"), MENU_UNDO);
    assert_eq!(get("MENU_REDO"), MENU_REDO);

    // 6. Key modifiers and high-bit dispatch flags (`src/keys.rs` and `src/edit_route.rs`).
    let keys_rs = parse_rust_u32_consts(&manifest_dir().join("src/keys.rs"));
    assert_eq!(get("LITH_MOD_SHIFT"), keys_rs["SHIFT"]);
    assert_eq!(get("LITH_MOD_CTRL"), keys_rs["CONTROL"]);
    assert_eq!(get("LITH_MOD_ALT"), keys_rs["ALT"]);
    assert_eq!(get("LITH_MOD_META"), keys_rs["META"]);
    assert_eq!(get("KEY_DEFAULT_ONLY"), keys_rs["KEY_DEFAULT_ONLY"]);
    assert_eq!(get("KEY_LET_GO"), keys_rs["KEY_LET_GO"]);

    let edit_route_rs = parse_rust_u32_consts(&manifest_dir().join("src/edit_route.rs"));
    assert_eq!(get("KEY_PLATFORM"), edit_route_rs["KEY_PLATFORM"]);
    assert_eq!(get("KEY_ASK"), edit_route_rs["KEY_ASK"]);
    assert_eq!(get("KEY_COMPOSING"), edit_route_rs["KEY_COMPOSING"]);

    // 7. IME clause styles and DOM mouse buttons.
    assert_eq!(get("LITH_CLAUSE_RAW"), 0);
    assert_eq!(get("LITH_CLAUSE_TARGET_CONVERTED"), 1);
    assert_eq!(get("LITH_CLAUSE_CONVERTED"), 2);
    assert_eq!(get("LITH_BTN_PRIMARY"), 0);
    assert_eq!(get("LITH_BTN_AUXILIARY"), 1);
    assert_eq!(get("LITH_BTN_SECONDARY"), 2);
    assert_eq!(get("LITH_BTN_BACK"), 3);
    assert_eq!(get("LITH_BTN_FORWARD"), 4);
    assert_eq!(get("LITH_BTN_COUNT"), 5);

    // 8. OS-tester ingress constants when enabled.
    #[cfg(feature = "os-tester")]
    {
        use lapis_host::os_tester::*;
        assert_eq!(get("LITH_INGRESS_MOUSE_DOWN"), INGRESS_MOUSE_DOWN);
        assert_eq!(get("LITH_INGRESS_MOUSE_UP"), INGRESS_MOUSE_UP);
        assert_eq!(get("LITH_INGRESS_MOUSE_MOVE"), INGRESS_MOUSE_MOVE);
        assert_eq!(get("LITH_INGRESS_WHEEL_DISCRETE"), INGRESS_WHEEL_DISCRETE);
        assert_eq!(get("LITH_INGRESS_WHEEL_TRACKPAD"), INGRESS_WHEEL_TRACKPAD);
        assert_eq!(get("LITH_INGRESS_MAGNIFY"), INGRESS_MAGNIFY);
        assert_eq!(get("LITH_INGRESS_KEY"), INGRESS_KEY);
    }

    // 9. CSS cursor indices (`crates/lapis/style-fields.json`).
    let cursors = parse_cursors_json(&manifest_dir().join("../lapis/style-fields.json"));
    assert_eq!(cursors.len(), 23);
    for (idx, css_name) in cursors.iter().enumerate() {
        let cname = format!("LITH_CURSOR_{}", css_name.to_ascii_uppercase().replace('-', "_"));
        assert_eq!(get(&cname), idx as u32, "cursor `{css_name}` index mismatch");
    }
}

#[test]
fn headers_compile_as_strict_c11_and_macos_m_has_no_copied_enums() {
    // Verify macos.m includes both headers and no longer duplicates wire enums or raw named_key decimals.
    let macos_m = std::fs::read_to_string(manifest_dir().join("native/macos.m")).unwrap();
    assert!(macos_m.contains("#include \"lith_wire.gen.h\""));
    assert!(macos_m.contains("#include \"apple_vk.h\""));
    for forbidden in [
        "enum { IN_MOVE",
        "enum { KF_PRINTABLE",
        "enum { ROUTE_TS",
        "enum { MENU_CUT",
        "enum { KEY_PLATFORM",
        "K_ENTER + 41",
        "case 36:",
        "case 110:",
    ] {
        assert!(!macos_m.contains(forbidden), "macos.m still contains legacy magic `{forbidden}`");
    }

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
_Static_assert(K_MENU == K_ENTER + 41, "K_MENU matches ContextMenu index");
_Static_assert(LITH_APPKIT_FN_KEY_MIN == 0xF700 && LITH_APPKIT_FN_KEY_MAX == 0xF8FF, "AppKit PUA");
_Static_assert(KEY_PLATFORM == 0x100 && KEY_ASK == 0x200 && KEY_COMPOSING == 0x400 && KEY_DEFAULT_ONLY == 0x800, "key flags");
int lith_wire_probe(void) { return IN_BARRIER + LITH_BARRIER_CONTEXT_MENU + kVK_ContextualMenu; }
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
