//! JSON grammar lives in lith-core. Only the borrowed UTF-16 variant needs
//! conversion. Error locations and context slices are always in JS units.
#![forbid(unsafe_code)]
use crate::text::encoding;
use crate::object::string::Repr;
use lith_abi::*;
use lith_core::json::{Error, Tape};
use std::borrow::Cow;

pub(crate) fn source(s: Repr<'_>) -> Cow<'_, [u8]> {
    match s {
        Repr::Ascii(s) | Repr::Wtf8(s) => Cow::Borrowed(s),
        Repr::Wide(s) => {
            let mut bytes = vec![0; encoding::utf8_len(s)];
            encoding::utf16_to_utf8(s, &mut bytes).unwrap();
            Cow::Owned(bytes)
        }
    }
}

fn units(bytes: &[u8]) -> Vec<u16> {
    let mut out = vec![0; bytes.len()];
    let n = encoding::utf8_to_utf16(bytes, &mut out).unwrap();
    out.truncate(n);
    out
}

#[cold]
pub(crate) fn diagnostic(src: &[u8], e: Error) -> Vec<u16> {
    let msg = e.message.or_else(|| match src.get(e.offset) {
        Some(b'0'..=b'9' | b'-') => Some("Unexpected number"),
        Some(b'"') => Some("Unexpected string"),
        _ => None,
    });
    if let Some(msg) = msg {
        let mut line = 1;
        let mut start = 0;
        // CR and LF are single bytes in every WTF-8 string. Count JS
        // units only for the two offsets printed by this diagnostic.
        let prefix = &src[..e.offset];
        for (i, &b) in prefix.iter().enumerate() {
            if matches!(b, 10 | 13) {
                if !(b == 10 && i > 0 && src[i - 1] == 13) {
                    line += 1
                }
                start = i + 1;
            }
        }
        let p = encoding::utf16_len(prefix).unwrap();
        let col = encoding::utf16_len(&prefix[start..]).unwrap() + 1;
        let suffix = if msg.ends_with("after JSON") {
            ""
        } else {
            " in JSON"
        };
        return format!("{msg}{suffix} at position {p} (line {line} column {col})")
            .encode_utf16()
            .collect();
    }
    if e.offset == src.len() {
        return "Unexpected end of JSON input".encode_utf16().collect();
    }
    // V8 prints at most 20 units. At most three bytes per UTF-16
    // unit, plus room to align either edge to a code point boundary.
    let mut lo = e.offset.saturating_sub(68);
    let mut hi = (e.offset + 68).min(src.len());
    while src[lo] & 0xc0 == 0x80 {
        lo += 1;
    }
    while hi < src.len() && src[hi] & 0xc0 == 0x80 {
        hi += 1;
    }
    let s = units(&src[lo..hi]);
    let p = encoding::utf16_len(&src[lo..e.offset]).unwrap();
    let mut out = Vec::new();
    if !matches!(
        src,
        b"undefined" | b"NaN" | b"Infinity" | b"[object Object]"
    ) {
        out.extend("Unexpected token '".encode_utf16());
        out.push(s[p]);
        out.extend("', ".encode_utf16());
    }
    let left = s.len() >= 21 && p >= 10;
    let right = s.len() >= 21 && p + 10 < s.len();
    if left {
        out.extend("...".encode_utf16())
    }
    out.push(34);
    out.extend_from_slice(&s[if left { p - 10 } else { 0 }..if right { p + 10 } else { s.len() }]);
    out.push(34);
    if right {
        out.extend("...".encode_utf16())
    }
    out.extend(" is not valid JSON".encode_utf16());
    out
}

fn escaped(bytes: &[u8]) -> Vec<u16> {
    let mut out = units(bytes);
    lith_core::json::unescape_units(&mut out).expect("validated JSON token");
    out
}

/// Emit UTF-16 directly into the builder. Unpaired surrogates must become
/// escapes, while a valid pair is emitted unchanged even across a WTF-8 run.
pub(crate) fn quote(units: impl Iterator<Item = u16>, mut put: impl FnMut(u16)) {
    put(34);
    for decoded in char::decode_utf16(units) {
        let escaped = match decoded {
            Ok(c @ ('"' | '\\')) => c as u8,
            Ok('\x08') => b'b',
            Ok('\x0c') => b'f',
            Ok('\n') => b'n',
            Ok('\r') => b'r',
            Ok('\t') => b't',
            Ok(c) if c >= ' ' => {
                for &u in c.encode_utf16(&mut [0; 2]).iter() { put(u); }
                continue;
            }
            other => {
                let u = match other {
                    Ok(c) => c as u16,
                    Err(e) => e.unpaired_surrogate(),
                };
                put(92);
                put(117);
                for shift in [12, 8, 4, 0] {
                    put(b"0123456789abcdef"[((u >> shift) & 15) as usize] as u16);
                }
                continue;
            }
        };
        put(92);
        put(escaped.into());
    }
    put(34);
}

// Construction is pre-order. The root is attached to the caller's output
// before the next allocation. The local cache pins its keys until eviction or completion.
// A null builder result means allocation or mutation failed. JSON null
// itself is a literal and never comes from the builder.
pub(crate) enum Build<'a> {
    Array,
    Object,
    Bytes(&'a [u8]),
    Wide(&'a [u16]),
    Pin(Value),
    Unpin(Value),
    Set(Value, Value, Value),
    Push(Value, Value),
}
pub(crate) fn string(raw: &[u8], build: &mut impl FnMut(Build<'_>) -> Value) -> Value {
    let bytes = &raw[1..raw.len() - 1];
    if bytes.contains(&b'\\') {
        build(Build::Wide(&escaped(bytes)))
    } else {
        build(Build::Bytes(bytes))
    }
}

pub(crate) fn parse(src: &[u8], output: Value, mut build: impl FnMut(Build<'_>) -> Value) -> Value {
    let tape = match Tape::scan(src) {
        Ok(t) => t,
        Err(e) => return build(Build::Wide(&diagnostic(src, e))),
    };
    read(&tape, 0, output, build)
}

pub(crate) fn number(tape: &Tape<'_>, i: usize) -> f64 {
    fast_float2::parse::<f64, _>(tape.scalar(i).unwrap()).unwrap()
}
// Same UTF-8 hash as FieldTable (TextEncoder replaces lone surrogates with
// U+FFFD and normalizes surrogate pairs to 4-byte UTF-8). Equality is always
// checked against the original UTF-16 code units.
pub(crate) fn key_hash(raw: &[u8]) -> u32 {
    let bytes = &raw[1..raw.len() - 1];
    let decoded;
    let bytes = if bytes.contains(&b'\\') {
        decoded = String::from_utf16_lossy(&escaped(bytes));
        decoded.as_bytes()
    } else if bytes.contains(&0xed) {
        decoded = String::from_utf16_lossy(&units(bytes));
        decoded.as_bytes()
    } else {
        bytes
    };
    bytes.iter().fold(5381u32, |h, &b| {
        h.wrapping_mul(33).wrapping_add(b as u32)
    })
}

pub(crate) fn matches_key(tape: &Tape<'_>, i: usize, key: &[u8]) -> bool {
    if tape.kind(i) != b'"' {
        return false;
    }
    let raw = tape.scalar(i).unwrap();
    let bytes = &raw[1..raw.len() - 1];
    if bytes.contains(&b'\\') {
        escaped(bytes) == units(key)
    } else if bytes.contains(&0xed) || key.contains(&0xed) {
        units(bytes) == units(key)
    } else {
        bytes == key
    }
}

pub(crate) fn read(
    tape: &Tape<'_>,
    mut i: usize,
    output: Value,
    mut build: impl FnMut(Build<'_>) -> Value,
) -> Value {
    let end = tape.next(i);
    // Raw token equality is sufficient for reuse. Distinct spellings of a
    // decoded key still meet in the record table. A duplicate property may
    // replace a subtree, so keep one independent pin per occupied slot.
    let mut keys = [None; 64];
    let mut parents = vec![(end, output, false)];
    while i < end {
        while parents.last().unwrap().0 == i {
            parents.pop();
        }
        let (_, parent, obj) = *parents.last().unwrap();
        let key = if obj {
            let raw = tape.scalar(i).unwrap();
            let hash = raw.iter().fold(0u32, |h, b| h.wrapping_mul(33) ^ u32::from(*b));
            let slot = &mut keys[hash as usize & 63];
            let k = match *slot {
                Some((token, k)) if token == raw => k,
                _ => {
                    let k = string(raw, &mut build);
                    if k == VAL_NULL { break; }
                    build(Build::Pin(k));
                    if let Some((_, old)) = slot.replace((raw, k)) {
                        build(Build::Unpin(old));
                    }
                    k
                }
            };
            i += 1;
            Some(k)
        } else {
            None
        };
        let kind = tape.kind(i);
        let v = match kind {
            b'{' => build(Build::Object),
            b'[' => build(Build::Array),
            b't' => VAL_TRUE,
            b'f' => VAL_FALSE,
            b'n' => VAL_NULL,
            b'"' => string(tape.scalar(i).unwrap(), &mut build),
            _ => Value::from_f64(number(tape, i)),
        };
        if v == VAL_NULL && kind != b'n' { break; }
        let op = match key {
            Some(k) => Build::Set(parent, k, v),
            None => Build::Push(parent, v),
        };
        if build(op) == VAL_NULL { break; }
        if matches!(kind, b'[' | b'{') {
            parents.push((tape.next(i), v, kind == b'{'))
        }
        i += 1;
    }
    for (_, k) in keys.into_iter().flatten() {
        build(Build::Unpin(k));
    }
    if i == end { VAL_UNDEFINED } else { VAL_NULL }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_keys_are_built_once_and_pins_balance_even_on_eviction() {
        for fields in [8, 128] {
            let row = (0..fields).map(|i| format!(r#""k{i}":0"#)).collect::<Vec<_>>().join(",");
            let input = format!("[{{{row}}},{{{row}}}]");
            let (mut built, mut pins, mut sets) = (0, 0, 0);
            parse(input.as_bytes(), VAL_NULL, |op| {
                match op {
                    Build::Bytes(_) => built += 1,
                    Build::Pin(_) => pins += 1,
                    Build::Unpin(_) => pins -= 1,
                    Build::Set(..) => sets += 1,
                    _ => {}
                }
                VAL_UNDEFINED
            });
            assert_eq!(sets, fields * 2);
            assert_eq!(pins, 0);
            if fields == 8 { assert_eq!(built, fields); }
        }
    }

    #[test]
    fn quote_roundtrip() {
        let s = [
            0, 1, 8, 9, 10, 12, 13, 34, 92, 0xd700, 0xd800, 0x41, 0xdc00, 0xd83d, 0xde00,
        ];
        let mut bytes = vec![0; encoding::utf8_len(&s)];
        encoding::utf16_to_utf8(&s, &mut bytes).unwrap();
        let mut quoted = Vec::new();
        quote(units(&bytes).into_iter(), |u| quoted.push(u));
        let q = String::from_utf16(&quoted).unwrap().into_bytes();
        assert_eq!(escaped(&q[1..q.len() - 1]), s);
        assert!(Tape::scan(&q).is_ok());
    }
    #[test]
    fn key_hash_and_match_lone_surrogates() {
        // Unescaped WTF-8 lone surrogate U+D800 (ED A0 80) must hash identically to escaped \ud800
        // and to TextEncoder's U+FFFD (EF BF BD), while still distinguishing U+D800 from U+DC00.
        let unescaped_hi = [b'"', 0xed, 0xa0, 0x80, b'"'];
        let escaped_hi = br#""\ud800""#;
        let replacement = [b'"', 0xef, 0xbf, 0xbd, b'"'];
        assert_eq!(key_hash(&unescaped_hi), key_hash(escaped_hi));
        assert_eq!(key_hash(&unescaped_hi), key_hash(&replacement));

        // Non-canonical WTF-8 surrogate pair (ED A0 BD ED B8 80) vs canonical 4-byte emoji (F0 9F 98 80).
        let split_pair = [b'"', 0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80, b'"'];
        let canon_pair = "\"😀\"".as_bytes();
        assert_eq!(key_hash(&split_pair), key_hash(canon_pair));
        let tape = Tape::scan(&split_pair).unwrap();
        assert!(matches_key(&tape, 0, "😀".as_bytes()));
        let hi_tape = Tape::scan(&unescaped_hi).unwrap();
        assert!(matches_key(&hi_tape, 0, &[0xed, 0xa0, 0x80]));
        assert!(!matches_key(&hi_tape, 0, &[0xed, 0xb0, 0x80]));
    }
}

#[test]
fn json_oom_releases_keys_and_stops_building() {
    for fail in 0..3 {
        let mut pins = 0;
        let mut failed = false;
        let status = parse(br#"{"first":null,"second":[]}"#, VAL_UNDEFINED, |op| {
            if matches!(op, Build::Unpin(_)) {
                pins -= 1;
            } else {
                assert!(!failed);
                match op {
                    Build::Pin(_) => pins += 1,
                    Build::Push(..) if fail == 0 => failed = true,
                    Build::Set(..) if fail == 1 => failed = true,
                    Build::Array if fail == 2 => failed = true,
                    _ => {}
                }
            }
            if failed { VAL_NULL } else { VAL_UNDEFINED }
        });
        assert_eq!(status, VAL_NULL);
        assert_eq!(pins, 0);
    }
}
