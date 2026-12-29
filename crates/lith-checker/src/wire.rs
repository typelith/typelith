//! JSON of the requests that a build sends a handful of times.
use tsrs_core::json::{JsonMap, Value};

pub fn object<const N: usize>(rows: [(&str, Value); N]) -> Value {
    let mut o = JsonMap::new();
    for (k, v) in rows {
        o.insert(k.to_string(), v);
    }
    Value::Object(o)
}
pub fn s(v: impl Into<String>) -> Value {
    Value::String(v.into())
}
pub fn n(v: i64) -> Value {
    Value::Number(v as f64)
}
pub fn strings(v: impl IntoIterator<Item = impl Into<String>>) -> Value {
    Value::Array(v.into_iter().map(|x| s(x)).collect())
}
pub fn get<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(o) => o.get(key),
        _ => None,
    }
}
pub fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    match get(v, key) {
        Some(Value::String(s)) => Some(s),
        _ => None,
    }
}
pub fn texts(v: &Value, key: &str) -> Vec<String> {
    match get(v, key) {
        Some(Value::Array(a)) => a.iter().filter_map(|x| if let Value::String(s) = x { Some(s.to_string()) } else { None }).collect(),
        _ => Vec::new(),
    }
}
pub fn number(v: &Value, key: &str) -> Result<u64, String> {
    match get(v, key) {
        Some(Value::Number(n)) => Ok(*n as u64),
        Some(Value::Integer(n)) => Ok(*n as u64),
        _ => Err(format!("{key} is not a number")),
    }
}
