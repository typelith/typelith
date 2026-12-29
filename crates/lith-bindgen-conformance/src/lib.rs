//! Random deep nested Bincode-LE cases (schemas and values), their Rust `bincode` 1.x bytes and the decoder
//! back from bytes, for the byte-identity fuzz against the TS cursor (`tests/bincode_le.rs` drives `bincode-le.mjs`).
//! The schema language is the one the TS combinators compose: scalars, str, bytes, Option (never directly nested: a TS
//! `T | undefined` cannot tell `Some(None)` apart), arrays, maps (scalar or string keys, unique), structs / tuples (at least
//! one field) and enums (u32 tag + a tuple of fields).
#![forbid(unsafe_code)]
use serde::de::{self, DeserializeSeed, Deserializer, EnumAccess, MapAccess, SeqAccess, VariantAccess, Visitor};
use serde::ser::{SerializeMap, SerializeSeq, SerializeTuple, SerializeTupleVariant, Serializer};
use serde::Serialize;
use std::fmt::{self, Write as _};

#[derive(Clone, Debug, PartialEq)]
pub enum Schema {
    Bool,
    U8,
    U16,
    U32,
    U64,
    I8,
    I16,
    I32,
    I64,
    F32,
    F64,
    Str,
    Bytes,
    Opt(Box<Schema>),
    Arr(Box<Schema>),
    Map(Box<Schema>, Box<Schema>),
    Tuple(Vec<Schema>),
    Enum(Vec<Vec<Schema>>),
}

#[derive(Clone, Debug)]
pub enum Value {
    Bool(bool),
    U(u64),
    I(i64),
    F32(f32),
    F64(f64),
    Str(String),
    Bytes(Vec<u8>),
    Opt(Option<Box<Value>>),
    Seq(Vec<Value>),
    Map(Vec<(Value, Value)>),
    Enum(u32, Vec<Value>),
}

/// Float equality by bits (NaN == NaN, 0.0 != -0.0): the bytes are what must match.
impl PartialEq for Value {
    fn eq(&self, other: &Value) -> bool {
        use Value::*;
        match (self, other) {
            (Bool(a), Bool(b)) => a == b,
            (U(a), U(b)) => a == b,
            (I(a), I(b)) => a == b,
            (F32(a), F32(b)) => a.to_bits() == b.to_bits(),
            (F64(a), F64(b)) => a.to_bits() == b.to_bits(),
            (Str(a), Str(b)) => a == b,
            (Bytes(a), Bytes(b)) => a == b,
            (Opt(a), Opt(b)) => a == b,
            (Seq(a), Seq(b)) => a == b,
            (Map(a), Map(b)) => a == b,
            (Enum(i, a), Enum(j, b)) => i == j && a == b,
            _ => false,
        }
    }
}

/// splitmix64: a fixed seed gives the same cases on every host.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next_u64() % n
    }
}

const SCALARS: [Schema; 13] = [
    Schema::Bool, Schema::U8, Schema::U16, Schema::U32, Schema::U64, Schema::I8, Schema::I16, Schema::I32, Schema::I64,
    Schema::F32, Schema::F64, Schema::Str, Schema::Bytes,
];
const KEYS: [Schema; 6] = [Schema::U8, Schema::U32, Schema::U64, Schema::I32, Schema::I64, Schema::Str];

/// A random schema at most `depth` containers deep; `opt_ok`: an Option may appear here (not directly inside an Option).
pub fn schema(rng: &mut Rng, depth: u32, opt_ok: bool) -> Schema {
    if depth == 0 || rng.below(10) < 3 {
        return SCALARS[rng.below(SCALARS.len() as u64) as usize].clone();
    }
    let d = depth - 1;
    match rng.below(if opt_ok { 5 } else { 4 }) {
        0 => Schema::Arr(Box::new(schema(rng, d, true))),
        1 => Schema::Map(Box::new(KEYS[rng.below(KEYS.len() as u64) as usize].clone()), Box::new(schema(rng, d, true))),
        2 => Schema::Tuple((0..1 + rng.below(4)).map(|_| schema(rng, d, true)).collect()),
        3 => Schema::Enum((0..1 + rng.below(4)).map(|_| (0..rng.below(3)).map(|_| schema(rng, d, true)).collect()).collect()),
        _ => Schema::Opt(Box::new(schema(rng, d, false))),
    }
}

fn float_bits<F: Fn(u64) -> bool>(rng: &mut Rng, nan: F, special: &[u64], raw: u64) -> u64 {
    match rng.below(8) {
        0 => special[rng.below(special.len() as u64) as usize],
        _ if nan(raw) => special[0],
        _ => raw,
    }
}

fn string(rng: &mut Rng) -> String {
    const RANGES: [(u32, u32); 6] = [(0x20, 0x7f), (0, 0x20), (0xa0, 0x800), (0x4e00, 0x9fff), (0xe000, 0xfffd), (0x1f300, 0x1faff)];
    (0..rng.below(12))
        .map(|_| {
            let (lo, hi) = RANGES[rng.below(RANGES.len() as u64) as usize];
            char::from_u32(lo + rng.below(u64::from(hi - lo)) as u32).unwrap_or('?')
        })
        .collect()
}

/// A random value of `s`.
pub fn value(rng: &mut Rng, s: &Schema) -> Value {
    let r = rng.next_u64();
    match s {
        Schema::Bool => Value::Bool(r & 1 == 1),
        Schema::U8 => Value::U(r & 0xff),
        Schema::U16 => Value::U(r & 0xffff),
        Schema::U32 => Value::U(r & 0xffff_ffff),
        Schema::U64 => Value::U([r, u64::MAX, 0, (1 << 53) + 1][rng.below(4) as usize]),
        Schema::I8 => Value::I(i64::from(r as i8)),
        Schema::I16 => Value::I(i64::from(r as i16)),
        Schema::I32 => Value::I(i64::from(r as i32)),
        Schema::I64 => Value::I([r as i64, i64::MIN, i64::MAX, -(1 << 53) - 1][rng.below(4) as usize]),
        Schema::F32 => {
            let special = [f32::NAN.to_bits(), 0x8000_0000, 0, f32::INFINITY.to_bits(), f32::NEG_INFINITY.to_bits(), 1];
            Value::F32(f32::from_bits(float_bits(rng, |b| f32::from_bits(b as u32).is_nan(), &special.map(u64::from), r & 0xffff_ffff) as u32))
        }
        Schema::F64 => {
            let special = [f64::NAN.to_bits(), 1 << 63, 0, f64::INFINITY.to_bits(), f64::NEG_INFINITY.to_bits(), 1];
            Value::F64(f64::from_bits(float_bits(rng, |b| f64::from_bits(b).is_nan(), &special, r)))
        }
        Schema::Str => Value::Str(string(rng)),
        Schema::Bytes => Value::Bytes((0..rng.below(40)).map(|_| rng.next_u64() as u8).collect()),
        Schema::Opt(inner) => Value::Opt((r & 1 == 1).then(|| Box::new(value(rng, inner)))),
        Schema::Arr(e) => Value::Seq((0..rng.below(5)).map(|_| value(rng, e)).collect()),
        Schema::Map(k, v) => {
            let mut entries: Vec<(Value, Value)> = Vec::new();
            for _ in 0..rng.below(5) {
                let key = value(rng, k);
                if entries.iter().all(|(seen, _)| *seen != key) {
                    let v = value(rng, v);
                    entries.push((key, v));
                }
            }
            Value::Map(entries)
        }
        Schema::Tuple(fields) => Value::Seq(fields.iter().map(|f| value(rng, f)).collect()),
        Schema::Enum(variants) => {
            let tag = rng.below(variants.len() as u64) as u32;
            Value::Enum(tag, variants[tag as usize].iter().map(|f| value(rng, f)).collect())
        }
    }
}

/// `value` as `schema` for serde (the bytes `bincode::serialize` gives for the Rust type the schema names).
pub struct Typed<'a>(pub &'a Schema, pub &'a Value);

impl Serialize for Typed<'_> {
    fn serialize<S: Serializer>(&self, ser: S) -> Result<S::Ok, S::Error> {
        use serde::ser::Error;
        let bad = || S::Error::custom(format!("value does not match {:?}", self.0));
        match (self.0, self.1) {
            (Schema::Bool, Value::Bool(b)) => ser.serialize_bool(*b),
            (Schema::U8, Value::U(u)) => ser.serialize_u8(*u as u8),
            (Schema::U16, Value::U(u)) => ser.serialize_u16(*u as u16),
            (Schema::U32, Value::U(u)) => ser.serialize_u32(*u as u32),
            (Schema::U64, Value::U(u)) => ser.serialize_u64(*u),
            (Schema::I8, Value::I(i)) => ser.serialize_i8(*i as i8),
            (Schema::I16, Value::I(i)) => ser.serialize_i16(*i as i16),
            (Schema::I32, Value::I(i)) => ser.serialize_i32(*i as i32),
            (Schema::I64, Value::I(i)) => ser.serialize_i64(*i),
            (Schema::F32, Value::F32(f)) => ser.serialize_f32(*f),
            (Schema::F64, Value::F64(f)) => ser.serialize_f64(*f),
            (Schema::Str, Value::Str(s)) => ser.serialize_str(s),
            (Schema::Bytes, Value::Bytes(b)) => ser.serialize_bytes(b),
            (Schema::Opt(_), Value::Opt(None)) => ser.serialize_none(),
            (Schema::Opt(inner), Value::Opt(Some(v))) => ser.serialize_some(&Typed(inner, v)),
            (Schema::Arr(e), Value::Seq(items)) => {
                let mut seq = ser.serialize_seq(Some(items.len()))?;
                for item in items {
                    seq.serialize_element(&Typed(e, item))?;
                }
                seq.end()
            }
            (Schema::Map(k, v), Value::Map(entries)) => {
                let mut map = ser.serialize_map(Some(entries.len()))?;
                for (key, val) in entries {
                    map.serialize_entry(&Typed(k, key), &Typed(v, val))?;
                }
                map.end()
            }
            (Schema::Tuple(fields), Value::Seq(items)) if fields.len() == items.len() => {
                let mut tuple = ser.serialize_tuple(fields.len())?;
                for (f, item) in fields.iter().zip(items) {
                    tuple.serialize_element(&Typed(f, item))?;
                }
                tuple.end()
            }
            (Schema::Enum(variants), Value::Enum(tag, items)) => {
                let fields = variants.get(*tag as usize).filter(|f| f.len() == items.len()).ok_or_else(bad)?;
                let mut v = ser.serialize_tuple_variant("Enum", *tag, VARIANTS[*tag as usize], fields.len())?;
                for (f, item) in fields.iter().zip(items) {
                    v.serialize_field(&Typed(f, item))?;
                }
                v.end()
            }
            _ => Err(bad()),
        }
    }
}

const VARIANTS: [&str; 4] = ["V0", "V1", "V2", "V3"];

/// Rust `bincode` 1.x's bytes of `v` as `s`.
pub fn encode(s: &Schema, v: &Value) -> Vec<u8> {
    bincode::serialize(&Typed(s, v)).expect("bincode serialize")
}

/// Rust `bincode` 1.x's decoding of `bytes` as `s` (all of them).
pub fn decode(s: &Schema, bytes: &[u8]) -> Result<Value, bincode::Error> {
    use bincode::Options;
    bincode::DefaultOptions::new().with_fixint_encoding().reject_trailing_bytes().deserialize_seed(Seed(s), bytes)
}

struct Seed<'a>(&'a Schema);

impl<'de> DeserializeSeed<'de> for Seed<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        let v = Visit(self.0);
        match self.0 {
            Schema::Bool => d.deserialize_bool(v),
            Schema::U8 => d.deserialize_u8(v),
            Schema::U16 => d.deserialize_u16(v),
            Schema::U32 => d.deserialize_u32(v),
            Schema::U64 => d.deserialize_u64(v),
            Schema::I8 => d.deserialize_i8(v),
            Schema::I16 => d.deserialize_i16(v),
            Schema::I32 => d.deserialize_i32(v),
            Schema::I64 => d.deserialize_i64(v),
            Schema::F32 => d.deserialize_f32(v),
            Schema::F64 => d.deserialize_f64(v),
            Schema::Str => d.deserialize_string(v),
            Schema::Bytes => d.deserialize_byte_buf(v),
            Schema::Opt(_) => d.deserialize_option(v),
            Schema::Arr(_) => d.deserialize_seq(v),
            Schema::Map(..) => d.deserialize_map(v),
            Schema::Tuple(fields) => d.deserialize_tuple(fields.len(), v),
            Schema::Enum(_) => d.deserialize_enum("Enum", &VARIANTS, v),
        }
    }
}

struct Visit<'a>(&'a Schema);

impl<'de> Visitor<'de> for Visit<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{:?}", self.0)
    }
    fn visit_bool<E: de::Error>(self, b: bool) -> Result<Value, E> {
        Ok(Value::Bool(b))
    }
    fn visit_u64<E: de::Error>(self, u: u64) -> Result<Value, E> {
        Ok(Value::U(u))
    }
    fn visit_i64<E: de::Error>(self, i: i64) -> Result<Value, E> {
        Ok(Value::I(i))
    }
    fn visit_f32<E: de::Error>(self, f: f32) -> Result<Value, E> {
        Ok(Value::F32(f))
    }
    fn visit_f64<E: de::Error>(self, f: f64) -> Result<Value, E> {
        Ok(Value::F64(f))
    }
    fn visit_string<E: de::Error>(self, s: String) -> Result<Value, E> {
        Ok(Value::Str(s))
    }
    fn visit_str<E: de::Error>(self, s: &str) -> Result<Value, E> {
        Ok(Value::Str(s.to_owned()))
    }
    fn visit_byte_buf<E: de::Error>(self, b: Vec<u8>) -> Result<Value, E> {
        Ok(Value::Bytes(b))
    }
    fn visit_bytes<E: de::Error>(self, b: &[u8]) -> Result<Value, E> {
        Ok(Value::Bytes(b.to_vec()))
    }
    fn visit_none<E: de::Error>(self) -> Result<Value, E> {
        Ok(Value::Opt(None))
    }
    fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        let Schema::Opt(inner) = self.0 else { return Err(de::Error::custom("not an option")) };
        Ok(Value::Opt(Some(Box::new(Seed(inner).deserialize(d)?))))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        match self.0 {
            Schema::Arr(e) => {
                while let Some(item) = seq.next_element_seed(Seed(e))? {
                    items.push(item);
                }
            }
            Schema::Tuple(fields) => return Fields(fields).visit_seq(seq),
            _ => return Err(de::Error::custom("not a sequence")),
        }
        Ok(Value::Seq(items))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let Schema::Map(k, v) = self.0 else { return Err(de::Error::custom("not a map")) };
        let mut entries = Vec::new();
        while let Some(key) = map.next_key_seed(Seed(k))? {
            entries.push((key, map.next_value_seed(Seed(v))?));
        }
        Ok(Value::Map(entries))
    }
    fn visit_enum<A: EnumAccess<'de>>(self, data: A) -> Result<Value, A::Error> {
        let Schema::Enum(variants) = self.0 else { return Err(de::Error::custom("not an enum")) };
        let (tag, variant): (u32, _) = data.variant()?;
        let fields = variants.get(tag as usize).ok_or_else(|| de::Error::custom("variant index out of range"))?;
        let Value::Seq(items) = variant.tuple_variant(fields.len(), Fields(fields))? else {
            return Err(de::Error::custom("enum fields"));
        };
        Ok(Value::Enum(tag, items))
    }
}

/// A struct / tuple / enum variant's fields in order.
struct Fields<'a>(&'a [Schema]);

impl<'de> Visitor<'de> for Fields<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{} fields", self.0.len())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        for f in self.0 {
            items.push(seq.next_element_seed(Seed(f))?.ok_or_else(|| de::Error::custom("too few fields"))?);
        }
        Ok(Value::Seq(items))
    }
}

// ---- The JSON lines the TS half reads (one case per line: {"s": schema, "v": value, "b": hex}) ----
// 64-bit integers are decimal strings (bigint), floats their IEEE bits as hex strings ("f32:3f800000"), bytes hex, an
// Option null or its value, a map a list of [key, value] pairs, an enum {"t": tag, "f": [fields]}.

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

pub fn unhex(text: &str) -> Vec<u8> {
    (0..text.len() / 2).map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).expect("hex")).collect()
}

pub fn schema_json(s: &Schema, out: &mut String) {
    let name = match s {
        Schema::Bool => "bool",
        Schema::U8 => "u8",
        Schema::U16 => "u16",
        Schema::U32 => "u32",
        Schema::U64 => "u64",
        Schema::I8 => "i8",
        Schema::I16 => "i16",
        Schema::I32 => "i32",
        Schema::I64 => "i64",
        Schema::F32 => "f32",
        Schema::F64 => "f64",
        Schema::Str => "str",
        Schema::Bytes => "bytes",
        Schema::Opt(inner) => {
            out.push_str("[\"opt\",");
            schema_json(inner, out);
            out.push(']');
            return;
        }
        Schema::Arr(e) => {
            out.push_str("[\"arr\",");
            schema_json(e, out);
            out.push(']');
            return;
        }
        Schema::Map(k, v) => {
            out.push_str("[\"map\",");
            schema_json(k, out);
            out.push(',');
            schema_json(v, out);
            out.push(']');
            return;
        }
        Schema::Tuple(fields) => {
            out.push_str("[\"tuple\",");
            list_json(fields, out);
            out.push(']');
            return;
        }
        Schema::Enum(variants) => {
            out.push_str("[\"enum\",[");
            for (i, v) in variants.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                list_json(v, out);
            }
            out.push_str("]]");
            return;
        }
    };
    let _ = write!(out, "\"{name}\"");
}

fn list_json(fields: &[Schema], out: &mut String) {
    out.push('[');
    for (i, f) in fields.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        schema_json(f, out);
    }
    out.push(']');
}

fn string_json(text: &str, out: &mut String) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

pub fn value_json(v: &Value, out: &mut String) {
    match v {
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::U(u) => {
            let _ = write!(out, "\"{u}\"");
        }
        Value::I(i) => {
            let _ = write!(out, "\"{i}\"");
        }
        Value::F32(f) => {
            let _ = write!(out, "\"f32:{:08x}\"", f.to_bits());
        }
        Value::F64(f) => {
            let _ = write!(out, "\"f64:{:016x}\"", f.to_bits());
        }
        Value::Str(s) => string_json(s, out),
        Value::Bytes(b) => {
            let _ = write!(out, "\"{}\"", hex(b));
        }
        Value::Opt(None) => out.push_str("null"),
        Value::Opt(Some(inner)) => value_json(inner, out),
        Value::Seq(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                value_json(item, out);
            }
            out.push(']');
        }
        Value::Map(entries) => {
            out.push('[');
            for (i, (k, val)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push('[');
                value_json(k, out);
                out.push(',');
                value_json(val, out);
                out.push(']');
            }
            out.push(']');
        }
        Value::Enum(tag, fields) => {
            let _ = write!(out, "{{\"t\":{tag},\"f\":");
            value_json(&Value::Seq(fields.clone()), out);
            out.push('}');
        }
    }
}
