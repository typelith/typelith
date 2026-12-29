//! Metadata shared by JNI and WinRT. Tape validates the entire input before we
//! walk a bounded tree, including the shape of escapes and numeric literals.
use crate::json::Tape;

#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(fields) => fields.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn str(&self) -> Option<&str> {
        if let Json::Str(s) = self { Some(s) } else { None }
    }
    pub fn arr(&self) -> Option<&[Json]> {
        if let Json::Arr(a) = self { Some(a) } else { None }
    }
}

pub fn parse_json(text: &str) -> Result<Json, String> {
    let tape = Tape::scan(text.as_bytes()).map_err(|e| {
        let mut reason = e.message.unwrap_or("unexpected JSON token").to_owned();
        if let Some(first) = reason.get_mut(..1) { first.make_ascii_lowercase(); }
        format!("JSON error at byte {}: {reason}", e.offset)
    })?;
    if tape.is_empty() {
        return Err("empty JSON".into());
    }
    tree(&tape, 0, 1)
}

fn unquote(raw: &[u8]) -> Result<String, String> {
    let inner = std::str::from_utf8(&raw[1..raw.len() - 1]).map_err(|_| "invalid UTF-8")?;
    if !inner.contains('\\') {
        return Ok(inner.to_owned());
    }
    let mut units = inner.encode_utf16().collect();
    crate::json::unescape_units(&mut units).ok_or("invalid JSON escape")?;
    Ok(String::from_utf16_lossy(&units))
}

fn tree(t: &Tape<'_>, i: usize, depth: usize) -> Result<Json, String> {
    if depth > 64 {
        return Err("nesting deeper than 64".into());
    }
    match t.kind(i) {
        b'{' | b'[' => {
            let object = t.kind(i) == b'{';
            let end = t.next(i);
            let mut at = i + 1;
            let (mut fields, mut items) = (Vec::new(), Vec::new());
            while at < end {
                if object {
                    let key = unquote(t.scalar(at).ok_or("missing key")?)?;
                    at += 1;
                    fields.push((key, tree(t, at, depth + 1)?));
                } else {
                    items.push(tree(t, at, depth + 1)?);
                }
                at = t.next(at);
            }
            Ok(if object { Json::Obj(fields) } else { Json::Arr(items) })
        }
        _ => {
            let s = t.scalar(i).ok_or("missing value")?;
            Ok(match s.first() {
                Some(b'"') => Json::Str(unquote(s)?),
                Some(b't') => Json::Bool(true),
                Some(b'f') => Json::Bool(false),
                Some(b'n') => Json::Null,
                _ => Json::Num(std::str::from_utf8(s).ok().and_then(|x| x.parse().ok()).ok_or("invalid number")?),
            })
        }
    }
}
