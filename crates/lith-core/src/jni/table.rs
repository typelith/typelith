//! Android module tables decoded once when the transport is installed.
use std::collections::HashMap;
pub use crate::wire_meta::{parse_json, Json};

/// A wire ⇄ JVM conversion (jni-emit.ts `conv`).
#[derive(Debug, Clone, PartialEq)]
pub enum Conv {
    Void,
    /// A primitive jvalue (`Z B C S I J F D`); inside an object (a container element, a listener argument, a suspend
    /// result) the boxed form.
    Prim(u8),
    Box(u8),
    Str,
    CharSequence,
    Bytes,
    Opt(Box<Conv>),
    /// A Java array: the element descriptor and the element conversion.
    Array(String, Box<Conv>),
    /// A List / Set: the class to build when writing.
    List(String, Box<Conv>),
    Map(String, Box<Conv>, Box<Conv>),
    /// A GlobalRef in the handle table; `true`: the object is checked against the class first (a `--cast` result).
    Handle(String, bool),
    Enum(String, Vec<String>),
    Proxy(ProxySpec),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProxySpec {
    pub interface: String,
    pub method: String,
    pub desc: String,
    pub params: Vec<Conv>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallKind {
    Virtual,
    Static,
    New,
    Companion,
    Get,
    Put,
    GetStatic,
    PutStatic,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Method {
    pub id: String,
    pub call: CallKind,
    pub class: String,
    pub name: String,
    pub desc: String,
    pub main: bool,
    pub suspend: bool,
    /// `companion`: the static field (`Companion` / `INSTANCE`) of `via_class` holding the receiver.
    pub via: Option<(String, String)>,
    pub this: Option<Conv>,
    pub args: Vec<Conv>,
    pub returns: Conv,
}

#[derive(Debug, Default)]
pub struct Table {
    pub modules: Vec<String>,
    pub classes: Vec<String>,
    pub methods: HashMap<String, std::sync::Arc<Method>>,
}

fn prim_letter(v: &Json, at: &str) -> Result<u8, String> {
    match v.str().map(str::as_bytes) {
        Some([c @ (b'Z' | b'B' | b'C' | b'S' | b'I' | b'J' | b'F' | b'D')]) => Ok(*c),
        _ => Err(format!("{at}: a primitive is one of Z B C S I J F D")),
    }
}

fn string_field(v: &Json, key: &str, at: &str) -> Result<String, String> {
    v.get(key).and_then(Json::str).map(str::to_owned).ok_or_else(|| format!("{at}: \"{key}\" is missing or not a string"))
}

pub fn conv(v: &Json, at: &str) -> Result<Conv, String> {
    if let Some(s) = v.str() {
        return match s {
            "void" => Ok(Conv::Void),
            "string" => Ok(Conv::Str),
            "charSequence" => Ok(Conv::CharSequence),
            "bytes" => Ok(Conv::Bytes),
            other => Err(format!("{at}: unknown conversion \"{other}\"")),
        };
    }
    let Json::Obj(fields) = v else { return Err(format!("{at}: a conversion is a string or an object")) };
    let Some((key, val)) = fields.first() else { return Err(format!("{at}: an empty conversion")) };
    let sub = |k: &str| v.get(k).ok_or_else(|| format!("{at}: \"{k}\" is missing")).and_then(|x| conv(x, at));
    Ok(match key.as_str() {
        "prim" => Conv::Prim(prim_letter(val, at)?),
        "box" => Conv::Box(prim_letter(val, at)?),
        "opt" => Conv::Opt(Box::new(conv(val, at)?)),
        "array" => Conv::Array(string_field(v, "array", at)?, Box::new(sub("of")?)),
        "list" => Conv::List(string_field(v, "list", at)?, Box::new(sub("of")?)),
        "map" => Conv::Map(string_field(v, "map", at)?, Box::new(sub("key")?), Box::new(sub("value")?)),
        "handle" => Conv::Handle(string_field(v, "handle", at)?, v.get("cast").is_some_and(|c| matches!(c, Json::Bool(true)))),
        "enum" => Conv::Enum(
            string_field(v, "enum", at)?,
            v.get("cases").and_then(Json::arr).ok_or_else(|| format!("{at}: \"cases\" is missing"))?
                .iter().map(|c| c.str().map(str::to_owned).ok_or_else(|| format!("{at}: a case is a string"))).collect::<Result<_, _>>()?,
        ),
        "proxy" => {
            let desc = string_field(v, "desc", at)?;
            let params: Vec<Conv> = v.get("params").and_then(Json::arr).ok_or_else(|| format!("{at}: \"params\" is missing"))?
                .iter().map(|p| conv(p, at)).collect::<Result<_, _>>()?;
            arity(&desc, params.len(), at)?;
            Conv::Proxy(ProxySpec { interface: string_field(v, "proxy", at)?, method: string_field(v, "method", at)?, desc, params })
        }
        other => return Err(format!("{at}: unknown conversion \"{other}\"")),
    })
}

/// The parameter count of a method descriptor (`(I[JLjava/lang/String;)V` → 3).
pub fn param_count(desc: &str) -> Option<usize> {
    let mut rest = desc.strip_prefix('(')?;
    let mut n = 0;
    while !rest.starts_with(')') {
        rest = rest.trim_start_matches('[');
        rest = if rest.starts_with('L') { rest.split_once(';')?.1 } else { rest.strip_prefix(|c| "ZBCSIJFD".contains(c))? };
        n += 1;
    }
    Some(n)
}

/// The VM reads as many arguments as the descriptor names, however many it was handed.
fn arity(desc: &str, given: usize, at: &str) -> Result<(), String> {
    match param_count(desc) {
        Some(n) if n == given => Ok(()),
        Some(n) => Err(format!("{at}: {desc} takes {n} arguments, the table gives {given}")),
        None => Err(format!("{at}: bad method descriptor {desc}")),
    }
}

fn method(id: &str, v: &Json) -> Result<Method, String> {
    let call = match string_field(v, "call", id)?.as_str() {
        "virtual" => CallKind::Virtual,
        "static" => CallKind::Static,
        "new" => CallKind::New,
        "companion" => CallKind::Companion,
        "get" => CallKind::Get,
        "put" => CallKind::Put,
        "get-static" => CallKind::GetStatic,
        "put-static" => CallKind::PutStatic,
        other => return Err(format!("{id}: unknown call kind \"{other}\"")),
    };
    let main = match string_field(v, "thread", id)?.as_str() {
        "main" => true,
        "any" => false,
        other => return Err(format!("{id}: unknown thread \"{other}\"")),
    };
    let via = match v.get("via") {
        Some(f) => Some((string_field(v, "viaClass", id)?, f.str().ok_or_else(|| format!("{id}: \"via\" is a string"))?.to_owned())),
        None => None,
    };
    if call == CallKind::Companion && via.is_none() {
        return Err(format!("{id}: a companion call names its \"via\" field"));
    }
    let this = v.get("self").map(|s| conv(s, id)).transpose()?;
    let needs_self = matches!(call, CallKind::Virtual | CallKind::Get | CallKind::Put);
    if needs_self != this.is_some() {
        return Err(format!("{id}: \"self\" goes with exactly the virtual / get / put calls"));
    }
    let args: Vec<Conv> = v.get("args").and_then(Json::arr).ok_or_else(|| format!("{id}: \"args\" is missing"))?
        .iter().map(|a| conv(a, id)).collect::<Result<_, _>>()?;
    if matches!(call, CallKind::Put | CallKind::PutStatic) && args.len() != 1 {
        return Err(format!("{id}: a field write takes one argument"));
    }
    let (desc, suspend) = (string_field(v, "desc", id)?, v.get("suspend") == Some(&Json::Bool(true)));
    if !matches!(call, CallKind::Get | CallKind::Put | CallKind::GetStatic | CallKind::PutStatic) {
        arity(&desc, args.len() + usize::from(suspend), id)?; // a suspend method's last parameter is the Continuation the bridge adds
    }
    let returns = conv(v.get("returns").ok_or_else(|| format!("{id}: \"returns\" is missing"))?, id)?;
    Ok(Method {
        id: id.to_owned(),
        call,
        class: string_field(v, "class", id)?,
        name: string_field(v, "name", id)?,
        desc,
        main,
        suspend,
        via,
        this,
        args,
        returns,
    })
}

impl Table {
    /// Adds the methods of one `.gen.jni.json` text (a method id already present must be the same entry).
    pub fn load(&mut self, text: &str) -> Result<(), String> {
        let doc = parse_json(text)?;
        if doc.get("version") != Some(&Json::Num(1.0)) {
            return Err("not a version 1 JNI table".into());
        }
        let module = doc.get("module").and_then(Json::str).ok_or("the table names no module")?.to_owned();
        let Some(Json::Obj(methods)) = doc.get("methods") else { return Err("the table has no methods object".into()) };
        let mut parsed = Vec::with_capacity(methods.len());
        for (id, m) in methods {
            if !id.starts_with(&format!("{module}:")) {
                return Err(format!("{id}: not a method of module {module}"));
            }
            let m = method(id, m)?;
            if let Some(old) = self.methods.get(id) {
                if **old != m {
                    return Err(format!("{id}: a different entry is already loaded"));
                }
            }
            parsed.push(m);
        }
        for c in doc.get("classes").and_then(Json::arr).unwrap_or(&[]) {
            let c = c.str().ok_or("a class is a string")?;
            if !self.classes.iter().any(|x| x == c) {
                self.classes.push(c.to_owned());
            }
        }
        for m in parsed {
            self.methods.insert(m.id.clone(), std::sync::Arc::new(m));
        }
        if !self.modules.contains(&module) {
            self.modules.push(module);
        }
        Ok(())
    }
}
