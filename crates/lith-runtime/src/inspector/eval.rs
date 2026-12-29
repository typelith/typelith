//! L1 has no managed call or allocation path. Its only property source is
//! the snapshot reader, which skips accessors and never dispatches a getter.
use super::*;
use crate::object::value;
use lith_abi::{ObjectHeader, TableObject, TYPE_MAP, VAL_FALSE, VAL_NULL, VAL_TRUE, VAL_UNDEFINED};

fn refuse() -> RpcError {
    refused("SideEffectFreeEvalFailed")
}
type ResultValue = Result<Value, RpcError>;
/// A string literal has no object on the managed heap, and reading never allocates one.
enum Operand {
    Value(Value),
    Text(String),
}
impl Operand {
    fn value(self) -> ResultValue {
        match self {
            Self::Value(v) => Ok(v),
            Self::Text(_) => Err(refuse()),
        }
    }
    fn number(self) -> Result<f64, RpcError> {
        self.value().and_then(|v| if v.is_number() { Ok(v.as_number()) } else { Err(refuse()) })
    }
    fn truthy(&self) -> bool {
        match self {
            Self::Value(v) => unsafe { value::truthy(*v) },
            Self::Text(s) => !s.is_empty(),
        }
    }
    fn equals(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Value(a), Self::Value(b)) => unsafe { value::equals(*a, *b, false) },
            (Self::Text(a), Self::Text(b)) => a == b,
            (Self::Text(s), Self::Value(v)) | (Self::Value(v), Self::Text(s)) => unsafe { heap::string_is(*v, s) },
        }
    }
}
struct Parser<'a> {
    input: &'a str,
    /// The right side of a decided `&&` or `||` is parsed, not read.
    skip: bool,
    heap: &'a Heap,
    frame: &'a DebugShadowFrame,
}
fn parse(heap: &Heap, frame: &DebugShadowFrame, input: &str) -> Result<Operand, RpcError> {
    if input.len() > 4096 {
        return Err(refuse());
    }
    let mut parser = Parser { input, skip: false, heap, frame };
    let result = parser.expr(0, 0)?;
    if !parser.input.trim().is_empty() {
        return Err(refuse());
    }
    Ok(result)
}
pub(super) fn read(heap: &Heap, frame: &DebugShadowFrame, input: &str) -> ResultValue {
    parse(heap, frame, input)?.value()
}
/// Whether a breakpoint condition holds.
pub(super) fn test(heap: &Heap, frame: &DebugShadowFrame, input: &str) -> Result<bool, RpcError> {
    Ok(parse(heap, frame, input)?.truthy())
}
fn boolean(b: bool) -> Value {
    if b {
        VAL_TRUE
    } else {
        VAL_FALSE
    }
}
fn name_token(input: &str) -> Option<(&str, &str)> {
    let input = input.trim_start();
    let n = input.find(|c: char| !c.is_alphanumeric() && c != '_' && c != '$').unwrap_or(input.len());
    (n != 0).then(|| input.split_at(n))
}

// Longest token first. Precedence zero is reserved for a top-level write.
fn operator(input: &str) -> Option<(&'static str, u8)> {
    [
        ("||", 1), ("&&", 2),
        ("===", 3), ("!==", 3),
        (">=", 4), ("<=", 4), (">", 4), ("<", 4),
        ("+", 5), ("-", 5), ("*", 6), ("/", 6), ("%", 6),
        ("=", 0),
    ].into_iter().find(|(op, _)| input.starts_with(op))
}

/// Binds tighter than every binary operator.
const UNARY: u8 = 7;

pub(super) fn assignment(input: &str) -> Option<(&str, &str)> {
    let (name, rest) = name_token(input)?;
    let rest = rest.trim_start();
    match operator(rest)? {
        ("=", _) if !rest.starts_with("==") => Some((name, &rest[1..])),
        _ => None,
    }
}

impl<'a> Parser<'a> {
    fn take(&mut self, token: &str) -> bool {
        if let Some(rest) = self.input.trim_start().strip_prefix(token) {
            self.input = rest;
            true
        } else {
            false
        }
    }
    fn name(&mut self) -> Result<&'a str, RpcError> {
        let (name, rest) = name_token(self.input).ok_or_else(refuse)?;
        self.input = rest;
        Ok(name)
    }
    fn text(&mut self, quote: char) -> Result<String, RpcError> {
        let mut text = String::new();
        let mut chars = self.input[1..].chars();
        loop {
            match chars.next().ok_or_else(refuse)? {
                c if c == quote => break,
                '\\' => text.push(match chars.next() {
                    Some('n') => '\n',
                    Some('t') => '\t',
                    Some(c @ ('\\' | '\'' | '"')) => c,
                    _ => return Err(refuse()),
                }),
                c => text.push(c),
            }
        }
        self.input = chars.as_str();
        Ok(text)
    }
    /// A JavaScript number literal (without separators).
    fn numeral(&mut self) -> Result<f64, RpcError> {
        let radix = match self.input.get(..2) {
            Some("0x" | "0X") => 16,
            Some("0o" | "0O") => 8,
            Some("0b" | "0B") => 2,
            _ => 10,
        };
        let mut previous = ' ';
        let end = self.input.find(|c: char| {
            let exponent_sign = radix == 10 && matches!(previous, 'e' | 'E') && matches!(c, '+' | '-');
            previous = c;
            !(c.is_ascii_alphanumeric() || c == '.' || exponent_sign)
        });
        let (text, rest) = self.input.split_at(end.unwrap_or(self.input.len()));
        self.input = rest;
        if radix == 10 {
            text.parse().map_err(|_| refuse())
        } else {
            u64::from_str_radix(&text[2..], radix).map(|n| n as f64).map_err(|_| refuse())
        }
    }
    fn binding(&self, name: &str) -> ResultValue {
        self.frame
            .function
            .sites
            .get(&self.frame.site)
            .ok_or_else(refuse)?
            .locals(&self.frame.roots)
            .find(|(k, _)| *k == name)
            .ok_or_else(refuse)?
            .1
            .ok_or_else(|| unavailable("<uninitialized>"))
    }
    fn expr(&mut self, min: u8, depth: u8) -> Result<Operand, RpcError> {
        if depth >= 32 {
            return Err(refuse());
        }
        self.input = self.input.trim_start();
        let mut value = if self.take("(") {
            let v = self.expr(0, depth + 1)?;
            if !self.take(")") {
                return Err(refuse());
            }
            v
        } else if self.take("!") {
            Operand::Value(boolean(!self.expr(UNARY, depth + 1)?.truthy()))
        } else if self.take("-") {
            let v = self.expr(UNARY, depth + 1)?;
            Operand::Value(if self.skip { VAL_UNDEFINED } else { Value::number(-v.number()?) })
        } else if let Some(quote) = self.input.chars().next().filter(|c| matches!(c, '"' | '\'')) {
            Operand::Text(self.text(quote)?)
        } else if self.input.strip_prefix('.').unwrap_or(self.input).starts_with(|c: char| c.is_ascii_digit()) {
            Operand::Value(Value::number(self.numeral()?))
        } else {
            Operand::Value(match self.name()? {
                "true" => VAL_TRUE,
                "false" => VAL_FALSE,
                "null" => VAL_NULL,
                "undefined" => VAL_UNDEFINED,
                "NaN" => Value::number(f64::NAN),
                "Infinity" => Value::number(f64::INFINITY),
                _ if self.skip => VAL_UNDEFINED,
                name => self.binding(name)?,
            })
        };
        loop {
            let key = if self.take(".") {
                self.name()?.to_owned()
            } else if self.take("[") {
                let v = self.expr(0, depth + 1)?;
                if !self.take("]") {
                    return Err(refuse());
                }
                match v {
                    _ if self.skip => String::new(),
                    Operand::Text(key) => key,
                    Operand::Value(v) if v.is_number() => v.as_number().to_string(),
                    Operand::Value(v) => unsafe { heap::string(v) }.ok_or_else(refuse)?,
                }
            } else {
                break;
            };
            let argument = if (key == "has" || key == "get") && self.take("(") {
                let k = self.expr(0, depth + 1)?;
                if !self.take(")") {
                    return Err(refuse());
                }
                Some(k)
            } else {
                None
            };
            if !self.skip {
                value = Operand::Value(self.member(value.value()?, &key, argument)?);
            }
        }
        loop {
            self.input = self.input.trim_start();
            let Some((op, prec)) = operator(self.input).filter(|(_, prec)| *prec >= min.max(1)) else {
                break;
            };
            self.input = &self.input[op.len()..];
            if op == "&&" || op == "||" {
                let decided = value.truthy() == (op == "||");
                let outer = self.skip;
                self.skip |= decided;
                let rhs = self.expr(prec + 1, depth + 1)?;
                self.skip = outer;
                if !decided {
                    value = rhs;
                }
                continue;
            }
            let rhs = self.expr(prec + 1, depth + 1)?;
            if self.skip {
                continue;
            }
            value = Operand::Value(if op == "===" || op == "!==" {
                boolean(value.equals(&rhs) == (op == "==="))
            } else {
                let (a, b) = (value.number()?, rhs.number()?);
                match op {
                    "+" => Value::number(a + b),
                    "-" => Value::number(a - b),
                    "*" => Value::number(a * b),
                    "/" => Value::number(a / b),
                    "%" => Value::number(a % b),
                    ">" => boolean(a > b),
                    "<" => boolean(a < b),
                    ">=" => boolean(a >= b),
                    "<=" => boolean(a <= b),
                    _ => return Err(refuse()),
                }
            });
        }
        Ok(value)
    }
    fn member(&self, value: Value, key: &str, argument: Option<Operand>) -> ResultValue {
        unsafe {
            let id = heap::read_id(self.heap, value).ok_or_else(refuse)?;
            if let Some(k) = argument {
                let table = heap::collection(self.heap, value).ok_or_else(refuse)?;
                if key == "get" && (*(table.0 as *const ObjectHeader)).type_id() != TYPE_MAP {
                    return Err(refuse());
                }
                let table = table.0 as *mut TableObject;
                let found = crate::object::table::find(table, k.value()?);
                return Ok(if key == "has" {
                    boolean(found.is_some())
                } else {
                    found
                        .map(|i| (*(*table).entries.add(i as usize)).value)
                        .unwrap_or(VAL_UNDEFINED)
                });
            }
            // Each lone surrogate decodes to one U+FFFD, so the count of units stays that of the string.
            if key == "length" {
                if let Some(text) = heap::string(value) {
                    return Ok(Value::number(text.encode_utf16().count() as f64));
                }
            }
            if let Some(element) = key
                .parse()
                .ok()
                .and_then(|i| heap::typed_element(self.heap, value, i))
            {
                return Ok(element);
            }
            let (from, count) = match heap::array_length(self.heap, id) {
                Some(len) if key == "length" => return Ok(Value::number(len as f64)),
                Some(_) => (key.parse().map_err(|_| refuse())?, 1),
                None => (0, usize::MAX),
            };
            let found = heap::properties(self.heap, id, from, count)
                .ok_or_else(refuse)?
                .into_iter()
                .find(|(k, _)| k == key);
            match found {
                Some((_, v)) => Ok(v),
                // An array or a record has no getter that could be hiding under the name. An object may.
                None if heap::is_data(self.heap, id) => Ok(VAL_UNDEFINED),
                None => Err(refuse()),
            }
        }
    }
}
