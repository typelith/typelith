//! The shared golden byte vectors of the wire (`tests/bindgen/bincode-vectors.jsonl`), produced by Rust
//! `bincode` 1.x — the side that defines the bytes. Hand-picked edge cases (every scalar's extremes, NaN / ±0 / ±∞ /
//! subnormal floats, empty / non-ASCII / control-character strings, empty and nested containers, every enum tag, the
//! plan's `[String: [OrderItem?]]`) and seeded random nested cases. The other halves check the same file:
//! `packages/compiler/test/bindgen-bincode.test.mjs` (the TS combinators and the `.gen.ts` emit-ts.ts writes) and
//! `tests/bindgen/apple/vectors/main.swift` (the Swift cursor of LithBindgen.swift; needs a Mac to run).
//! The checked-in file must equal what this generates byte for byte; `LITH_UPDATE_GOLDEN=1` rewrites it.
use lith_bindgen_conformance::{decode, encode, hex, schema, schema_json, value, value_json, Rng, Schema, Value};
use std::path::PathBuf;

const SEED: u64 = 0x0d87_0003_5e70_0002;
const RANDOM: usize = 200;
const DEPTH: u32 = 4;

fn b(s: Schema) -> Box<Schema> {
    Box::new(s)
}
fn some(v: Value) -> Value {
    Value::Opt(Some(Box::new(v)))
}
fn s(text: &str) -> Value {
    Value::Str(text.to_owned())
}

fn edge_cases() -> Vec<(Schema, Value)> {
    use Schema as S;
    use Value as V;
    let order_item = S::Tuple(vec![S::Str, S::U32, S::F64]);
    let mut out = vec![
        (S::Bool, V::Bool(false)),
        (S::Bool, V::Bool(true)),
        (S::U8, V::U(0)),
        (S::U8, V::U(255)),
        (S::U16, V::U(0xffff)),
        (S::U32, V::U(0xffff_ffff)),
        (S::U64, V::U(0)),
        (S::U64, V::U(u64::MAX)),
        (S::U64, V::U((1 << 53) + 1)),
        (S::I8, V::I(-128)),
        (S::I8, V::I(127)),
        (S::I16, V::I(-32768)),
        (S::I32, V::I(i64::from(i32::MIN))),
        (S::I32, V::I(-1)),
        (S::I64, V::I(i64::MIN)),
        (S::I64, V::I(i64::MAX)),
        (S::I64, V::I(-(1 << 53) - 1)),
    ];
    for bits in [0x3fc0_0000u32, 0x8000_0000, 0, 0x7fc0_0000, 0x7f80_0000, 0xff80_0000, 1, 0x7f7f_ffff] {
        out.push((S::F32, V::F32(f32::from_bits(bits))));
    }
    for bits in [0x3ff8_0000_0000_0000u64, 1 << 63, 0, 0x7ff8_0000_0000_0000, 0x7ff0_0000_0000_0000, 0xfff0_0000_0000_0000, 1, 0x3fb9_9999_9999_999a] {
        out.push((S::F64, V::F64(f64::from_bits(bits))));
    }
    for text in ["", "é", "中文字符", "😀🎉", "a\u{0}b\u{1f}c", "\"\\/", "\u{7f}\u{80}\u{ffff}", "\u{feff}x"] {
        out.push((S::Str, s(text)));
    }
    out.extend([
        (S::Bytes, V::Bytes(vec![])),
        (S::Bytes, V::Bytes(vec![0, 1, 0x7f, 0x80, 0xfe, 0xff])),
        (S::Opt(b(S::U8)), V::Opt(None)),
        (S::Opt(b(S::U8)), some(V::U(7))),
        (S::Opt(b(S::Str)), some(s(""))),
        (S::Arr(b(S::U8)), V::Seq(vec![])),
        (S::Arr(b(S::U8)), V::Seq(vec![V::U(1), V::U(2), V::U(3)])),
        (S::Arr(b(S::Opt(b(S::I32)))), V::Seq(vec![V::Opt(None), some(V::I(-1)), V::Opt(None)])),
        (S::Arr(b(S::Arr(b(S::Str)))), V::Seq(vec![V::Seq(vec![]), V::Seq(vec![s("a"), s("bc")])])),
        (S::Map(b(S::Str), b(S::I64)), V::Map(vec![])),
        (S::Map(b(S::Str), b(S::I64)), V::Map(vec![(s("k"), V::I(-1))])),
        (S::Map(b(S::Str), b(S::I64)), V::Map(vec![(s("x"), V::I(1)), (s("\u{feff}x"), V::I(2))])),
        (S::Map(b(S::U32), b(S::Arr(b(S::Bool)))), V::Map(vec![(V::U(1), V::Seq(vec![V::Bool(true)])), (V::U(0), V::Seq(vec![]))])),
        (S::Map(b(S::I64), b(S::Opt(b(S::F32)))), V::Map(vec![(V::I(-5), V::Opt(None))])),
        (S::Tuple(vec![S::U8, S::Str, S::F64]), V::Seq(vec![V::U(9), s("x"), V::F64(-2.5)])),
        (S::Tuple(vec![S::Tuple(vec![S::Bool]), S::Opt(b(S::Tuple(vec![S::U16, S::I8])))]),
            V::Seq(vec![V::Seq(vec![V::Bool(true)]), some(V::Seq(vec![V::U(513), V::I(-2)]))])),
        // an example: [String: [OrderItem?]]
        (S::Map(b(S::Str), b(S::Arr(b(S::Opt(b(order_item.clone())))))), V::Map(vec![
            (s("cart"), V::Seq(vec![some(V::Seq(vec![s("tea"), V::U(2), V::F64(3.25)])), V::Opt(None)])),
            (s("empty"), V::Seq(vec![])),
        ])),
        (S::Opt(b(S::Arr(b(S::Map(b(S::Str), b(S::Bytes)))))), some(V::Seq(vec![V::Map(vec![(s("blob"), V::Bytes(vec![0xde, 0xad]))])]))),
    ]);
    let e = S::Enum(vec![vec![], vec![S::U8], vec![S::Str, S::Opt(b(S::U64))], vec![S::Arr(b(S::I16))]]);
    out.extend([
        (e.clone(), V::Enum(0, vec![])),
        (e.clone(), V::Enum(1, vec![V::U(200)])),
        (e.clone(), V::Enum(2, vec![s("t"), some(V::U(u64::MAX))])),
        (e.clone(), V::Enum(3, vec![V::Seq(vec![V::I(-32768), V::I(32767)])])),
        (S::Opt(b(e.clone())), some(V::Enum(0, vec![]))),
        (S::Arr(b(e)), V::Seq(vec![V::Enum(2, vec![s(""), V::Opt(None)]), V::Enum(1, vec![V::U(0)])])),
    ]);
    out
}

#[test]
fn shared_vectors_are_rust_bincodes_bytes_and_checked_in() {
    let mut cases = edge_cases();
    let mut rng = Rng::new(SEED);
    for _ in 0..RANDOM {
        let sc = schema(&mut rng, DEPTH, true);
        let v = value(&mut rng, &sc);
        cases.push((sc, v));
    }
    let mut text = String::new();
    for (i, (sc, v)) in cases.iter().enumerate() {
        let bytes = encode(sc, v);
        assert_eq!(&decode(sc, &bytes).unwrap_or_else(|e| panic!("vector {i}: bincode cannot decode its own bytes: {e}")), v, "vector {i}");
        text.push_str("{\"s\":");
        schema_json(sc, &mut text);
        text.push_str(",\"v\":");
        value_json(v, &mut text);
        text.push_str(",\"b\":\"");
        text.push_str(&hex(&bytes));
        text.push_str("\"}\n");
    }
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/bindgen/bincode-vectors.jsonl");
    if std::env::var("LITH_UPDATE_GOLDEN").as_deref() == Ok("1") {
        std::fs::write(&file, &text).unwrap();
    }
    let checked_in = std::fs::read_to_string(&file)
        .unwrap_or_else(|e| panic!("{}: {e} (LITH_UPDATE_GOLDEN=1 cargo test -p lith-bindgen-conformance writes it)", file.display()));
    assert!(checked_in == text, "{} differs from what Rust bincode gives (LITH_UPDATE_GOLDEN=1 rewrites it)", file.display());
}
