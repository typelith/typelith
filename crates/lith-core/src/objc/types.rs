//! What a declared signature means: the layout of its types in memory, their encoding, and how the two kinds of memory rules of
//! Objective-C follow from a selector.
use std::fmt;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scalar { Bool, I8, U8, I16, U16, I32, U32, I64, U64, F32, F64 }
impl Scalar {
    /// The numbers are those of `scalarOf` in packages/std/src/lith/objc.ts.
    pub fn of(number: u32) -> Option<Scalar> {
        use Scalar::*;
        [Bool, I8, U8, I16, U16, I32, U32, I64, U64, F32, F64].get(number as usize).copied()
    }
    pub fn size(self) -> usize {
        use Scalar::*;
        match self { Bool | I8 | U8 => 1, I16 | U16 => 2, I32 | U32 | F32 => 4, I64 | U64 | F64 => 8 }
    }
    pub fn is_float(self) -> bool {
        matches!(self, Scalar::F32 | Scalar::F64)
    }
    fn name(self) -> &'static str {
        use Scalar::*;
        match self { Bool => "bool", I8 => "int8", U8 => "uint8", I16 => "int16", U16 => "uint16", I32 => "int32", U32 => "uint32", I64 => "int64", U64 => "uint64", F32 => "float", F64 => "double" }
    }
    fn code(self) -> char {
        use Scalar::*;
        match self {
            // `BOOL` is a `signed char` on a Mac with an Intel processor
            Bool => if cfg!(target_arch = "x86_64") { 'c' } else { 'B' },
            I8 => 'c', U8 => 'C', I16 => 's', U16 => 'S', I32 => 'i', U32 => 'I', I64 => 'q', U64 => 'Q', F32 => 'f', F64 => 'd',
        }
    }
}

/// An object, and what stands for it in the program.
#[derive(Clone, Debug)]
pub enum Object {
    /// `id`, or an object of a class
    Any(Option<String>),
    /// A `Class`
    Class,
    /// An object of Core Foundation or of a framework like it, which the runtime only knows as a pointer
    Foundation,
    /// `NSString`, `NSNumber`, `NSData` and `NSError` as values
    Text, Number, Data, Fault,
    List(Arc<Type>),
    Set(Arc<Type>),
    Map(Arc<Type>, Arc<Type>),
}

#[derive(Clone, Debug)]
pub enum Type {
    Void,
    Scalar(Scalar),
    Selector,
    /// An address
    Pointer,
    Object(Object),
    Struct(Vec<Arc<Type>>),
    Block(Arc<Signature>),
    /// A pointer to one value, which the callee can write
    Out(Arc<Type>),
    /// `NSError **`
    Error,
}
impl Type {
    /// The scalars it consists of, with their places; a pointer of any kind counts as one.
    pub fn leaves(&self) -> Vec<(usize, Scalar)> {
        let mut out = Vec::new();
        self.place(0, &mut out);
        out
    }
    fn place(&self, at: usize, out: &mut Vec<(usize, Scalar)>) {
        match self {
            Type::Void => {}
            Type::Scalar(s) => out.push((at, *s)),
            Type::Struct(fields) => for (offset, field) in offsets(fields) { field.place(at + offset, out) },
            _ => out.push((at, Scalar::U64)),
        }
    }
    pub fn align(&self) -> usize {
        match self {
            Type::Void => 1,
            Type::Scalar(s) => s.size(),
            Type::Struct(fields) => fields.iter().map(|f| f.align()).max().unwrap_or(1),
            _ => 8,
        }
    }
    pub fn size(&self) -> usize {
        match self {
            Type::Void => 0,
            Type::Scalar(s) => s.size(),
            Type::Struct(fields) => offsets(fields).last().map_or(0, |(at, last)| at + last.size()).next_multiple_of(self.align()),
            _ => 8,
        }
    }
    pub fn is_void(&self) -> bool {
        matches!(self, Type::Void)
    }
    /// As `@encode` writes it.
    pub fn encoding(&self) -> String {
        match self {
            Type::Void => "v".into(),
            Type::Scalar(s) => s.code().into(),
            Type::Selector => ":".into(),
            Type::Pointer | Type::Object(Object::Foundation) => "^v".into(),
            Type::Object(Object::Class) => "#".into(),
            Type::Object(_) => "@".into(),
            Type::Struct(fields) => format!("{{?={}}}", fields.iter().map(|f| f.encoding()).collect::<String>()),
            Type::Block(_) => "@?".into(),
            Type::Out(of) => format!("^{}", of.encoding()),
            Type::Error => "^@".into(),
        }
    }
}
/// The fields of a struct with their places.
pub fn offsets(fields: &[Arc<Type>]) -> impl Iterator<Item = (usize, &Type)> {
    fields.iter().scan(0, |end, f| {
        let at = usize::next_multiple_of(*end, f.align());
        *end = at + f.size();
        Some((at, &**f))
    })
}
/// As a person would name it in an error.
impl fmt::Display for Type {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Type::Void => f.write_str("void"),
            Type::Scalar(s) => f.write_str(s.name()),
            Type::Selector => f.write_str("SEL"),
            Type::Pointer => f.write_str("pointer"),
            Type::Object(o) => match o {
                Object::Any(None) => f.write_str("id"),
                Object::Any(Some(name)) => f.write_str(name),
                Object::Class => f.write_str("Class"),
                Object::Foundation => f.write_str("CFTypeRef"),
                Object::Text => f.write_str("NSString"),
                Object::Number => f.write_str("NSNumber"),
                Object::Data => f.write_str("NSData"),
                Object::Fault => f.write_str("NSError"),
                Object::List(of) => write!(f, "NSArray<{of}>"),
                Object::Set(of) => write!(f, "NSSet<{of}>"),
                Object::Map(k, v) => write!(f, "NSDictionary<{k}, {v}>"),
            },
            Type::Struct(fields) => {
                f.write_str("a struct of ")?;
                fields.iter().enumerate().try_for_each(|(i, t)| write!(f, "{}{t}", if i > 0 { ", " } else { "" }))
            }
            Type::Block(_) => f.write_str("a block"),
            Type::Out(of) => write!(f, "a pointer to {of}"),
            Type::Error => f.write_str("NSError**"),
        }
    }
}

/// The arguments and the result of a method or a block, without what is hidden (the object and the selector, or the block).
#[derive(Clone, Debug)]
pub struct Signature {
    pub arguments: Vec<Arc<Type>>,
    pub result: Arc<Type>,
}
impl Signature {
    /// `hidden` has the encodings of the hidden arguments.
    pub fn encoding(&self, hidden: &str) -> String {
        self.result.encoding() + hidden + &self.arguments.iter().map(|a| a.encoding()).collect::<String>()
    }
}

/// What the name of a method says about the ownership of its result (the method families of ARC).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Alloc,
    Init,
    /// `new`, `copy` and `mutableCopy`: the result belongs to the caller
    Owned,
    None,
}
impl Family {
    pub fn of(selector: &str) -> Family {
        let name = selector.split(':').next().unwrap_or("").trim_start_matches('_');
        let is = |family: &str| name.strip_prefix(family).is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_lowercase()));
        if is("alloc") { Family::Alloc } else if is("init") { Family::Init } else if is("new") || is("copy") || is("mutableCopy") { Family::Owned } else { Family::None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_family_ends_before_a_capital() {
        for (selector, family) in [("init", Family::Init), ("initWithURL:", Family::Init), ("initialize", Family::None), ("copyWithZone:", Family::Owned), ("copyright", Family::None),
            ("newsletter", Family::None), ("new", Family::Owned), ("_mutableCopy", Family::Owned), ("mutableCopying", Family::None), ("alloc", Family::Alloc), ("string", Family::None)] {
            assert_eq!(Family::of(selector), family, "{selector}");
        }
    }

    #[test]
    fn a_struct_is_laid_out_as_in_c() {
        let t = |s| Arc::new(Type::Scalar(s));
        // CMTime: { int64 value; int32 timescale; uint32 flags; int64 epoch }, and one with holes
        let time = Type::Struct(vec![t(Scalar::I64), t(Scalar::I32), t(Scalar::U32), t(Scalar::I64)]);
        assert_eq!((time.size(), time.align(), time.encoding().as_str()), (24, 8, "{?=qiIq}"));
        let holes = Type::Struct(vec![t(Scalar::U8), Arc::new(Type::Struct(vec![t(Scalar::U8), t(Scalar::I16)])), t(Scalar::F64), t(Scalar::I8)]);
        assert_eq!((holes.size(), holes.leaves()), (24, vec![(0, Scalar::U8), (2, Scalar::U8), (4, Scalar::I16), (8, Scalar::F64), (16, Scalar::I8)]));
    }
}
