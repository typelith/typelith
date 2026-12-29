//! Wire conformance: 10,000 random deep nested cases (dicts, arrays, options, enums, structs, all scalar
//! widths, strings, bytes) are byte-identical between Rust `bincode` 1.x and lith bindgen's TS Bincode-LE cursor, both
//! ways: the TS writer reproduces bincode's bytes from the value, the TS reader decodes them back to the same value (its
//! re-encoding is checked again), and bincode decodes the TS bytes back to the value. The TS half runs under `node`
//! (Node 26 strips the types; NODE overrides the binary). No node means this test fails, it is never skipped.
use lith_bindgen_conformance::{decode, encode, hex, schema, schema_json, unhex, value, value_json, Rng};
use std::path::PathBuf;
use std::process::Command;

const CASES: usize = 10_000;
const SEED: u64 = 0x0d87_0002_b1c0_de1e;
const DEPTH: u32 = 6;

#[test]
fn ts_cursor_matches_rust_bincode_on_10000_random_nested_cases() {
    let mut rng = Rng::new(SEED);
    let mut lines = String::new();
    let mut cases = Vec::with_capacity(CASES);
    for _ in 0..CASES {
        let s = schema(&mut rng, DEPTH, true);
        let v = value(&mut rng, &s);
        let bytes = encode(&s, &v);
        assert_eq!(decode(&s, &bytes).expect("bincode decodes its own bytes"), v);
        lines.push_str("{\"s\":");
        schema_json(&s, &mut lines);
        lines.push_str(",\"v\":");
        value_json(&v, &mut lines);
        lines.push_str(",\"b\":\"");
        lines.push_str(&hex(&bytes));
        lines.push_str("\"}\n");
        cases.push((s, v, bytes));
    }
    let deepest = cases.iter().map(|(s, ..)| depth(s)).max().unwrap_or(0);
    assert!(deepest >= DEPTH, "the generator reached depth {deepest}");

    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("bincode-le-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let input = dir.join("cases.jsonl");
    let output = dir.join("ts.txt");
    std::fs::write(&input, &lines).unwrap();
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("bincode-le.mjs");
    let node = std::env::var("NODE").unwrap_or_else(|_| "node".into());
    let run = Command::new(&node).arg(&script).arg(&input).arg(&output).output().unwrap_or_else(|e| {
        panic!("cannot run `{node}` for the TS half of the Bincode-LE fuzz ({e}); install Node 26 or set NODE")
    });
    assert!(
        run.status.success(),
        "TS half failed: {}\n{}",
        String::from_utf8_lossy(&run.stdout),
        String::from_utf8_lossy(&run.stderr)
    );
    let ts = std::fs::read_to_string(&output).unwrap();
    let ts: Vec<&str> = ts.lines().collect();
    assert_eq!(ts.len(), CASES, "one TS encoding per case");
    for (i, ((s, v, bytes), ts_hex)) in cases.iter().zip(&ts).enumerate() {
        assert_eq!(*ts_hex, hex(bytes), "case {i}: TS bytes differ from bincode's for {s:?}");
        let back = decode(s, &unhex(ts_hex)).unwrap_or_else(|e| panic!("case {i}: bincode cannot decode the TS bytes: {e}"));
        assert_eq!(&back, v, "case {i}: bincode decodes the TS bytes to another value");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

fn depth(s: &lith_bindgen_conformance::Schema) -> u32 {
    use lith_bindgen_conformance::Schema::*;
    match s {
        Opt(x) | Arr(x) => 1 + depth(x),
        Map(_, v) => 1 + depth(v),
        Tuple(fs) => 1 + fs.iter().map(depth).max().unwrap_or(0),
        Enum(vs) => 1 + vs.iter().flatten().map(depth).max().unwrap_or(0),
        _ => 0,
    }
}
