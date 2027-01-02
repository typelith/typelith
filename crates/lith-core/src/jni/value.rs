//! Types and values of Java as safe code has them. A [`Type`] is read from a descriptor and has the classes in it, so a value is
//! compared with the class that is meant before Java sees it.
use super::sys::{jobject, jvalue, Env, PRIM_ORDER};
use super::vm::{class_named, core, env, framed, result, Fail, Reference, Result, BOXES};

/// A value between the program and Java.
#[derive(Clone, Debug)]
pub enum Value {
    Null,
    Boolean(bool),
    Number(f64),
    Long(i64),
    /// A string, or one unit of it for a `char`.
    Text(Vec<u16>),
    Object(Reference),
    /// The elements of an array of primitives, in the order of bytes of the machine.
    Elements(Vec<u8>),
    List(Vec<Value>),
}

#[derive(Debug)]
pub(super) enum Kind {
    Void,
    /// One of [`PRIM_ORDER`]
    Primitive(u8),
    /// `java.lang.String`, a value and not an object here
    Text,
    /// `java.lang.Integer` and its like, also a value
    Boxed(u8),
    Object,
    /// An array of primitives
    Elements(u8),
    /// An array of anything else
    List(Box<Type>),
}
#[derive(Debug)]
pub struct Type {
    pub(super) kind: Kind,
    /// As Java source spells it: `java.lang.String[]`
    pub(super) name: String,
    /// None for a primitive and void.
    class: Option<Reference>,
}

fn place(k: u8) -> usize {
    PRIM_ORDER.iter().position(|p| *p == k).expect("a primitive")
}
fn width(k: u8) -> usize {
    match k {
        b'Z' | b'B' => 1,
        b'C' | b'S' => 2,
        b'I' | b'F' => 4,
        _ => 8,
    }
}
fn bad(desc: &str) -> Fail {
    Fail::Type(format!("\"{desc}\" is not a descriptor of Java"))
}

impl Type {
    /// Any object, which needs no comparison.
    pub(super) const OBJECT: Type = Type { kind: Kind::Object, name: String::new(), class: None };
    /// The type at the start of `desc`, and what is left.
    fn read(env: Env, desc: &str) -> Result<(Type, &str)> {
        let first = *desc.as_bytes().first().ok_or_else(|| bad(desc))?;
        if first == b'V' {
            return Ok((Type { kind: Kind::Void, name: "void".into(), class: None }, &desc[1..]));
        }
        if PRIM_ORDER.contains(&first) {
            return Ok((Type { kind: Kind::Primitive(first), name: BOXES[place(first)].1.into(), class: None }, &desc[1..]));
        }
        if first == b'[' {
            let (of, rest) = Type::read(env, &desc[1..])?;
            let class = class_named(env, &desc[..desc.len() - rest.len()].replace('/', "."))?;
            let (name, kind) = (format!("{}[]", of.name), match of.kind {
                Kind::Void => return Err(bad(desc)),
                Kind::Primitive(k) => Kind::Elements(k),
                _ => Kind::List(Box::new(of)),
            });
            return Ok((Type { kind, name, class: Some(class) }, rest));
        }
        let end = desc.find(';').filter(|_| first == b'L').ok_or_else(|| bad(desc))?;
        let name = desc[1..end].replace('/', ".");
        let boxed = name.strip_prefix("java.lang.").and_then(|n| BOXES.iter().position(|(b, _)| *b == n));
        let kind = match boxed {
            Some(i) => Kind::Boxed(PRIM_ORDER[i]),
            None if name == "java.lang.String" => Kind::Text,
            None => Kind::Object,
        };
        Ok((Type { kind, class: Some(class_named(env, &name)?), name }, &desc[end + 1..]))
    }
    pub(super) fn parse(env: Env, desc: &str) -> Result<Type> {
        match Type::read(env, desc)? {
            (t, "") => Ok(t),
            _ => Err(bad(desc)),
        }
    }
    /// The parameters and the result of a method.
    pub(super) fn method(env: Env, desc: &str) -> Result<(Vec<Type>, Type)> {
        let (mut rest, mut parameters) = (desc.strip_prefix('(').ok_or_else(|| bad(desc))?, Vec::new());
        loop {
            if let Some(result) = rest.strip_prefix(')') {
                return Ok((parameters, Type::parse(env, result)?));
            }
            let (t, after) = Type::read(env, rest)?;
            parameters.push(t);
            rest = after;
        }
    }
    /// The letter of the JNI functions for this type.
    pub(super) fn letter(&self) -> u8 {
        match self.kind {
            Kind::Void => b'V',
            Kind::Primitive(k) => k,
            _ => b'L',
        }
    }
    /// A primitive, or nothing.
    pub(super) fn is_plain(&self) -> bool {
        matches!(self.kind, Kind::Void | Kind::Primitive(_))
    }
    pub(super) fn is_void(&self) -> bool {
        matches!(self.kind, Kind::Void)
    }

    /// `value` for Java. An object is a local reference, or one that `value` holds.
    pub(super) fn lower(&self, env: Env, value: &Value, what: &dyn Fn() -> String) -> Result<jvalue> {
        let refuse = || Err(Fail::Type(format!("{} must be {}", what(), self.name)));
        let core = core(env)?;
        let object = match (&self.kind, value) {
            (Kind::Primitive(k), _) => return primitive(*k, value).map_or_else(refuse, Ok),
            (Kind::Void, _) => return refuse(),
            (_, Value::Null) => std::ptr::null_mut(),
            (Kind::Boxed(k), Value::Number(_) | Value::Long(_) | Value::Boolean(_) | Value::Text(_)) => match primitive(*k, value) {
                Some(v) => core.boxes[place(*k)].wrap(env, v)?,
                None => return refuse(),
            },
            (Kind::Elements(b'C'), Value::Text(units)) => self.elements(env, b'C', units.len(), units.as_ptr().cast())?,
            (Kind::Elements(k), Value::Elements(bytes)) if *k != b'C' && bytes.len() % width(*k) == 0 => self.elements(env, *k, bytes.len() / width(*k), bytes.as_ptr().cast())?,
            (Kind::List(of), Value::List(items)) => {
                let class = of.class.as_ref().expect("no list of primitives");
                // SAFETY: a live class, and each item is an instance of it: `lower` compared them.
                unsafe {
                    let array = env.new_object_array(items.len(), class.raw());
                    result(env, jvalue { l: array })?;
                    for (i, item) in items.iter().enumerate() {
                        framed(env, 8, || {
                            let item = of.lower(env, item, &|| format!("Element {i} of {}", what().to_lowercase()))?;
                            env.array_set(array, i, item.l);
                            result(env, item).map(drop)
                        })?;
                    }
                    array
                }
            }
            (Kind::Text | Kind::Object, Value::Text(units)) => {
                let text = env.new_string(units);
                result(env, jvalue { l: text })?;
                text
            }
            (Kind::Object, Value::Boolean(_)) => core.boxes[place(b'Z')].wrap(env, primitive(b'Z', value).expect("a boolean"))?,
            (Kind::Object, Value::Long(_)) => core.boxes[place(b'J')].wrap(env, primitive(b'J', value).expect("a long"))?,
            (_, Value::Object(o)) => o.raw(),
            _ => return refuse(),
        };
        self.check(env, object, what)?;
        Ok(jvalue { l: object })
    }
    /// That `object`, a live reference or null, is an instance of this type.
    pub(super) fn check(&self, env: Env, object: jobject, what: &dyn Fn() -> String) -> Result<()> {
        let Some(class) = &self.class else { return Ok(()) };
        // SAFETY: a live class and, by the caller, a live object or null.
        unsafe {
            if object.is_null() || env.instance_of(object, class.raw()) {
                return Ok(());
            }
            let real = super::vm::name_of(env, core(env)?, env.object_class(object))?;
            Err(Fail::Type(format!("{} must be {}, not {real}", what(), self.name)))
        }
    }
    /// A new array of primitives of `length` elements at `data`, which the caller has.
    fn elements(&self, env: Env, k: u8, length: usize, data: *const std::ffi::c_void) -> Result<jobject> {
        let array = env.new_prim_array(k, length);
        result(env, jvalue { l: array })?;
        // SAFETY: a new array of this kind and length, and `data` has as many elements. A `Vec<u8>` is aligned for every kind: the
        // allocator aligns to 16, and the VM copies bytes.
        unsafe { env.prim_region_set(k, array, length, data) };
        Ok(array)
    }

    /// The value of a result of this type.
    /// # Safety
    /// `value` must be of this type; an object must be live, or null.
    pub(super) unsafe fn lift(&self, env: Env, value: jvalue) -> Result<Value> {
        // SAFETY: by the caller, the member of the union that the kind names is the one that was written.
        unsafe {
            if let Kind::Primitive(k) = self.kind {
                return Ok(from_primitive(k, value));
            }
            if self.is_void() || value.l.is_null() {
                return Ok(Value::Null);
            }
            Ok(match &self.kind {
                Kind::Text => Value::Text(env.string_units(value.l)),
                Kind::Boxed(k) => from_primitive(*k, core(env)?.boxes[place(*k)].unwrap(env, *k, value.l)),
                Kind::Elements(k) => {
                    let length = env.array_len(value.l);
                    if *k == b'C' {
                        let mut units = vec![0u16; length];
                        env.prim_region_get(*k, value.l, length, units.as_mut_ptr().cast());
                        return Ok(Value::Text(units));
                    }
                    let mut bytes = vec![0u8; length * width(*k)];
                    env.prim_region_get(*k, value.l, length, bytes.as_mut_ptr().cast());
                    Value::Elements(bytes)
                }
                Kind::List(of) => {
                    let item = |i| framed(env, 8, || of.lift(env, jvalue { l: env.array_get(value.l, i) }));
                    Value::List((0..env.array_len(value.l)).map(item).collect::<Result<_>>()?)
                }
                _ => Value::Object(Reference::new(env, value.l)?),
            })
        }
    }

    /// The object that stands for a value of this type in an `Object[]`, and for the result of a proxy.
    /// # Safety
    /// As [`Type::lift`].
    pub(super) unsafe fn wrap(&self, env: Env, value: jvalue) -> Result<jobject> {
        match self.kind {
            Kind::Void => Ok(std::ptr::null_mut()),
            Kind::Primitive(k) => core(env)?.boxes[place(k)].wrap(env, value),
            // SAFETY: by the caller, an object.
            _ => Ok(unsafe { value.l }),
        }
    }
    /// The value that `object` stands for.
    /// # Safety
    /// `object` must be a live object that [`Type::wrap`], or Java by the same rules, made for this type.
    pub(super) unsafe fn unwrap(&self, env: Env, object: jobject) -> Result<jvalue> {
        Ok(match self.kind {
            // SAFETY: by the caller, an object of the class of this primitive.
            Kind::Primitive(k) => unsafe { core(env)?.boxes[place(k)].unwrap(env, k, object) },
            _ => jvalue { l: object },
        })
    }
}

/// `value` as the primitive `k`, when it is one. The program has looked at the range of a number.
fn primitive(k: u8, value: &Value) -> Option<jvalue> {
    Some(match (k, value) {
        (b'Z', Value::Boolean(v)) => jvalue { z: *v },
        (b'B', Value::Number(v)) => jvalue { b: *v as i8 },
        (b'S', Value::Number(v)) => jvalue { s: *v as i16 },
        (b'I', Value::Number(v)) => jvalue { i: *v as i32 },
        (b'F', Value::Number(v)) => jvalue { f: *v as f32 },
        (b'D', Value::Number(v)) => jvalue { d: *v },
        (b'J', Value::Long(v)) => jvalue { j: *v },
        (b'C', Value::Text(units)) if units.len() == 1 => jvalue { c: units[0] },
        _ => return None,
    })
}
/// # Safety
/// `v` must have been written as a `k`.
unsafe fn from_primitive(k: u8, v: jvalue) -> Value {
    // SAFETY: by the caller.
    unsafe {
        match k {
            b'Z' => Value::Boolean(v.z),
            b'B' => Value::Number(v.b.into()),
            b'S' => Value::Number(v.s.into()),
            b'I' => Value::Number(v.i.into()),
            b'F' => Value::Number(v.f.into()),
            b'D' => Value::Number(v.d),
            b'C' => Value::Text(vec![v.c]),
            _ => Value::Long(v.j),
        }
    }
}

/// A primitive type, or the class that stands for it where there has to be an object.
fn as_object(env: Env, desc: &str) -> Result<Type> {
    let t = Type::parse(env, desc)?;
    match t.kind {
        Kind::Primitive(k) => Type::parse(env, &format!("Ljava/lang/{};", BOXES[place(k)].0)),
        _ => Ok(t),
    }
}
/// A new object for `value`, of the type of a descriptor.
pub fn make(desc: &str, value: &Value) -> Result<Reference> {
    let env = env()?;
    let t = as_object(env, desc)?;
    framed(env, 16, || {
        let object = t.lower(env, value, &|| "The value".into())?;
        // SAFETY: `lower` gives an object for every type that is not a primitive, which `as_object` excludes.
        unsafe {
            if object.l.is_null() {
                return Err(Fail::Type(format!("The value must be {}", t.name)));
            }
            Reference::new(env, object.l)
        }
    })
}
/// An object as the type of a descriptor.
pub fn convert(object: &Reference, desc: &str) -> Result<Value> {
    let env = env()?;
    let t = as_object(env, desc)?;
    framed(env, 8, || {
        t.check(env, object.raw(), &|| "The object".into())?;
        // SAFETY: a live object that was just compared with the type.
        unsafe { t.lift(env, jvalue { l: object.raw() }) }
    })
}
