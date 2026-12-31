//! Protocol scripts: each script under tests/scripts/ is replayed on the core and its expect lines are compared.

#[path = "support/mirror.rs"]
mod mirror;
#[path = "support/script.rs"]
mod script;

use script::run_script;
use std::path::Path;

#[test]
fn protocol_scripts() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/scripts");
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let mut failures = vec![];
    let mut count = 0;
    for f in &files {
        let script = std::fs::read_to_string(f).unwrap();
        count += 1;
        if let Err(e) = run_script(&script) {
            failures.push(format!("{}: {e}", f.file_name().unwrap().to_string_lossy()));
        }
    }
    assert!(count >= 10, "expected the script library, found {count} scripts");
    assert!(failures.is_empty(), "{} of {count} scripts failed:\n{}", failures.len(), failures.join("\n"));
}
