// Build-only projection of abi_entries!. No Rust source is shipped.
use super::{abi, json_string};
use std::collections::{BTreeMap, BTreeSet};

pub struct Entry {
    pub symbol: &'static str,
    pub alias: &'static str,
    pub export: &'static str,
    pub result_hint: &'static str,
    pub convention: &'static str,
    pub args: &'static [Arg],
    pub result: &'static str,
}

pub struct Arg {
    pub name: &'static str,
    pub ty: &'static str,
    pub attrs: &'static [(&'static str, &'static str)],
}

type Escapes = BTreeMap<(&'static str, &'static str), &'static str>;

fn escapes() -> Escapes {
    let mut map = Escapes::new();
    for line in include_str!("entries-escape.txt").lines() {
        let mut words = line.split('#').next().unwrap().split_whitespace();
        let Some(pattern) = words.next() else {
            continue;
        };
        let facts: Vec<_> = words.collect();
        assert!(!facts.is_empty(), "missing escape facts: {line}");
        let mut found = false;
        for e in abi::ENTRIES.iter().chain(abi::JIT) {
            if !pattern
                .strip_suffix('*')
                .map_or(e.symbol == pattern, |prefix| e.symbol.starts_with(prefix))
            {
                continue;
            }
            found = true;
            for fact in &facts {
                let (arg, mode) = fact.split_once('=').expect("escape: expected name=mode");
                assert!(
                    e.args.iter().any(|a| a.name == arg),
                    "unknown escape parameter {}.{arg}",
                    e.symbol
                );
                assert!(
                    matches!(mode, "capture" | "nocapture" | "returns"),
                    "bad escape: {fact}"
                );
                assert!(
                    map.insert((e.symbol, arg), mode).is_none(),
                    "duplicate escape: {line}"
                );
            }
        }
        assert!(found, "unknown escape entry: {pattern}");
    }
    map
}

// For role=out, kind describes the slot contents. The parameter itself is always a pointer.
fn kind(ty: &str) -> (&str, &str) {
    let k = match ty {
        "()" => "void",
        "bool" | "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "u64" | "i64" | "usize" | "f32"
        | "f64" | "Value" | "TypeId" | "Status" | "PortId" | "DetachedHandle"
        | "SharedBlockHandle" => ty,
        "*mutIsolate" => "IsolatePtr",
        "*mutHeap" => "HeapPtr",
        "*mutIsolateReference" => "IsolateRefPtr",
        "OwnedIsolateReference" => "OwnedIsolateRef",
        "*constu8" => "ConstU8Ptr",
        "*mutu8" => "MutU8Ptr",
        "RecordOut" => "RecordOutPtr",
        "Option<RefreshHook>" => "RefreshHookOpt",
        "Option<IdleHook>" => "IdleHookOpt",
        "ExternalBytes" => "ExternalBytesByVal",
        "TeardownHook" => "RawPtr",
        _ if ty.starts_with('*') => "RawPtr",
        _ => {
            let inner = ty
                .strip_prefix("ObjectPtr<")
                .and_then(|s| s.strip_suffix('>'))
                .unwrap_or_else(|| panic!("unknown ABI kind {ty}"));
            return (
                "ObjectPtr",
                match inner {
                    "ArrayObject<Value>" => "ValueArray",
                    "ArrayObject<JsFloat>" => "NumberArray",
                    // Private object subtypes only cross as their common header.
                    "NativeObject" | "SlotObject" => "ObjectHeader",
                    "ObjectHeader" | "StringHeader" | "BytesObject" | "TableObject"
                    | "ClosureObject" | "BigIntObject" => inner,
                    _ => panic!("unknown object pointee {inner}"),
                },
            );
        }
    };
    (k, "")
}

fn projection(k: &str, pointee: &str, hint: &str) -> String {
    let ts = match (k, pointee) {
        ("void", _) => "void",
        ("bool", _) => "boolean",
        ("Value", _) => "unknown",
        ("u64", _) => "bigint",
        ("PortId", _) => "PortToken",
        ("DetachedHandle", _) => "Detached",
        ("IsolateRefPtr" | "OwnedIsolateRef", _) => "IsolateReference",
        ("ConstU8Ptr", _) | ("ObjectPtr", "BytesObject") => "Bytes",
        ("ObjectPtr", "StringHeader") => "string",
        ("ObjectPtr", "ValueArray") => "unknown[]",
        ("ObjectPtr", "TableObject") => "Table",
        ("ObjectPtr", "ClosureObject") => "Function",
        (
            "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "usize" | "f32" | "f64" | "TypeId"
            | "Status",
            _,
        ) => "number",
        _ => panic!("unsupported managed ABI kind: {k} {pointee}"),
    };
    let ty = if hint.is_empty() { ts } else { hint };
    format!(",\"managedType\":{}", json_string(ty))
}

fn fields(k: &str, pointee: &str) -> String {
    let mut s = format!(r#""kind":"{k}""#);
    if !pointee.is_empty() {
        s.push_str(&format!(r#","pointee":"{pointee}""#));
    }
    s
}

fn entry(e: &Entry, domain: &str, escapes: &Escapes) -> String {
    let symbol = e.symbol;
    let alias = e.alias;
    let managed = !e.export.is_empty();
    let export = if managed {
        assert!(
            e.export.as_bytes()[0].is_ascii_lowercase()
                && e.export.bytes().all(|b| b.is_ascii_alphanumeric())
        );
        format!(r#"{{"name":"{}","module":"runtime"}}"#, e.export)
    } else {
        "null".into()
    };
    let mut params = Vec::new();
    let mut has_isolate = false;
    let mut out_count = 0;
    for a in e.args {
        let name = a.name;
        let raw = a.ty.replace(' ', "");
        let mut role = match raw.as_str() {
            "*mutIsolate" => "isolate",
            "*mutHeap" => "heap",
            _ => "arg",
        };
        let mut hint = "";
        let mut owner = match raw.as_str() {
            "DetachedHandle" | "OwnedIsolateReference" => "consume_linear",
            _ => "borrow",
        };
        for &(attr, val) in a.attrs {
            match attr {
                "out" if role == "arg" && val.is_empty() => role = "out",
                "birth" if role == "arg" && raw == "u32" && val.is_empty() => role = "birth",
                "ts" if managed && hint.is_empty() && !val.is_empty() => hint = val,
                "consume_linear" | "shared_retain"
                    if raw == "SharedBlockHandle" && owner == "borrow" =>
                {
                    owner = attr
                }
                _ => panic!("{symbol}.{name}: invalid attribute {attr}"),
            }
        }
        has_isolate |= role == "isolate";
        let ty = if role == "out" {
            out_count += 1;
            raw.strip_prefix("*mut").expect("out must be *mut T")
        } else {
            &raw
        };
        let (k, p) = kind(ty);
        let mut f = fields(k, p);
        if managed && matches!(role, "arg" | "out") {
            f.push_str(&projection(k, p, hint));
        }
        let escape = escapes.get(&(symbol, name)).copied().unwrap_or("capture");
        params.push(format!(
            r#"{{"name":"{name}",{f},"role":"{role}","escape":"{escape}","ownership":"{owner}"}}"#
        ));
    }
    let result = e.result.replace(' ', "");
    let (k, p) = kind(&result);
    let convention = match (e.convention, k, out_count) {
        ("status_out", "Status", 1) => "status_out",
        ("infallible", "Value", 0) => "direct",
        ("value_exc_sentinel", "Value", 0) if has_isolate => "value_exc_sentinel",
        (_, "Value", _) => panic!("{symbol}: declare [infallible] or [value_exc_sentinel] with an isolate"),
        ("", "ObjectPtr", 0) => "nullable_ptr",
        ("", _, 0) => "direct",
        _ => panic!("{symbol}: status_out requires Status and exactly one out"),
    };
    let mut ret = fields(k, p);
    if managed && out_count == 0 {
        ret.push_str(&projection(
            if k == "Status" { "void" } else { k },
            p,
            e.result_hint,
        ));
    }
    format!(
        r#"{{"symbol":"{symbol}","alias":"{alias}","domain":"{domain}","managed":{export},"params":[{}],"ret":{{{ret},"convention":"{convention}"}}}}"#,
        params.join(",")
    )
}

pub fn generate(hash: u64) -> String {
    let escapes = escapes();
    let mut entries = Vec::new();
    let mut symbols = BTreeSet::new();
    let mut aliases = BTreeSet::new();
    let mut exports = BTreeSet::new();
    for (domain, rows) in [("entries", abi::ENTRIES), ("jit", abi::JIT)] {
        for e in rows {
            assert!(
                symbols.insert(e.symbol) && aliases.insert(e.alias),
                "duplicate ABI entry {}",
                e.symbol
            );
            assert!(
                e.export.is_empty() || exports.insert(e.export),
                "duplicate managed name {}",
                e.export
            );
            entries.push(entry(e, domain, &escapes));
        }
    }
    assert!(!entries.is_empty());
    format!(
        r#"{{"schemaVersion":1,"layoutHash":"{hash:016x}","entries":[{}]}}"#,
        entries.join(",")
    )
}
