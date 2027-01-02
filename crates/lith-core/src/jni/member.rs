//! Classes, and the calls of their methods, constructors and fields. A [`Member`] is found by name and descriptor, and a call compares
//! the values with that descriptor, so neither can reach Java with the wrong type.
use crate::seat::inside;
use super::sys::{jfieldID, jmethodID, jvalue, Env};
use super::value::{Type, Value};
use super::vm::{class_named, core, env, framed, result, Fail, Reference, Result};
use std::sync::Arc;

/// A class, found by its binary name.
#[derive(Clone, Debug)]
pub struct Class {
    pub(super) object: Reference,
    pub(super) name: Arc<str>,
}
impl Class {
    /// `name` is that of `Class.getName`: `java.util.Map$Entry`.
    pub fn find(name: &str) -> Result<Class> {
        Ok(Class { object: class_named(env()?, name)?, name: name.into() })
    }
    /// A class made of the bytes of a class file, for the loader that finds the classes of the program.
    pub fn define(name: &str, bytes: &[u8]) -> Result<Class> {
        let env = env()?;
        let loader = &core(env)?.loader;
        framed(env, 8, || {
            // SAFETY: a live class loader, which outlives the call.
            let class = result(env, jvalue { l: unsafe { env.define_class(&name.replace('.', "/"), loader.raw(), bytes) } })?;
            // SAFETY: a jvalue that was made of a reference.
            let class = unsafe { class.l };
            // Android answers null, without an exception.
            if class.is_null() {
                return Err(Fail::Missing("This Java VM takes no new classes at run time, and the one that `extend` needs is not there. A build for Android puts those into classes.dex: the application has to be made with the classes.dex of this build".into()));
            }
            // SAFETY: the class is a live local reference.
            let object = unsafe { Reference::new(env, class)? };
            Ok(Class { object, name: name.into() })
        })
    }
    pub fn object(&self) -> Reference {
        self.object.clone()
    }
}

/// What a [`Member`] is. The numbers are those of `packages/std/src/lith/jni.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Method = 0,
    StaticMethod = 1,
    Constructor = 2,
    /// The implementation of this very class, also when that of the object overrides it
    Super = 3,
    Get = 4,
    Set = 5,
    StaticGet = 6,
    StaticSet = 7,
}
impl Kind {
    pub fn of(number: u32) -> Option<Kind> {
        use Kind::*;
        [Method, StaticMethod, Constructor, Super, Get, Set, StaticGet, StaticSet].get(number as usize).copied()
    }
    fn on_object(self) -> bool {
        matches!(self, Kind::Method | Kind::Super | Kind::Get | Kind::Set)
    }
}

/// A method, a constructor or a field. Its class stays loaded, so the id stays valid.
#[derive(Debug)]
pub struct Member {
    class: Class,
    kind: Kind,
    id: usize,
    pub(super) parameters: Vec<Type>,
    pub(super) result: Type,
    /// No value of it is an object, so a call makes no local reference and needs no frame for them.
    plain: bool,
    /// `java.util.List.get`
    pub(super) label: Arc<str>,
}
impl Member {
    /// `descriptor` is that of the method or the field.
    pub fn find(class: &Class, name: &str, descriptor: &str, kind: Kind) -> Result<Member> {
        let env = env()?;
        // for the exception, when there is no such member
        framed(env, 8, || Member::look_up(env, class, name, descriptor, kind))
    }
    fn look_up(env: Env, class: &Class, name: &str, descriptor: &str, kind: Kind) -> Result<Member> {
        let fixed = matches!(kind, Kind::StaticMethod | Kind::StaticGet | Kind::StaticSet);
        // SAFETY: a live class.
        let id = unsafe {
            match kind {
                Kind::Get | Kind::Set | Kind::StaticGet | Kind::StaticSet => env.field_id(class.object.raw(), name, descriptor, fixed) as usize,
                _ => env.method_id(class.object.raw(), if kind == Kind::Constructor { "<init>" } else { name }, descriptor, fixed) as usize,
            }
        };
        if let Err(mut fail) = result(env, jvalue { j: 0 }) {
            if let Fail::Java(t) = &mut fail {
                if t.class == "java.lang.NoSuchMethodError" || t.class == "java.lang.NoSuchFieldError" {
                    // HotSpot has only the name here
                    t.message = Some(format!("{}.{name}{descriptor}", class.name).encode_utf16().collect());
                }
            }
            return Err(fail);
        }
        Member::from_id(env, class.clone(), name, descriptor, kind, id)
    }

    /// Builds a member whose id is already known (e.g. from `FromReflectedMethod`), avoiding a second `GetMethodID`
    /// lookup that Android rejects on hidden default interface methods.
    pub(super) fn from_id(env: Env, class: Class, name: &str, descriptor: &str, kind: Kind, id: usize) -> Result<Member> {
        let void = || Type::parse(env, "V");
        let (parameters, result) = match kind {
            Kind::Get | Kind::StaticGet => (Vec::new(), Type::parse(env, descriptor)?),
            Kind::Set | Kind::StaticSet => (vec![Type::parse(env, descriptor)?], void()?),
            _ => Type::method(env, descriptor)?,
        };
        let label = if kind == Kind::Constructor { format!("new {}", class.name) } else { format!("{}.{name}", class.name) };
        let plain = kind != Kind::Constructor && parameters.iter().chain([&result]).all(Type::is_plain);
        Ok(Member { class, kind, id, parameters, result, plain, label: label.into() })
    }

    /// Calls it. The first value is the object, for what belongs to one.
    pub fn call(&self, values: &[Value]) -> Result<Value> {
        let env = env()?;
        let (object, values) = match (self.kind.on_object(), values) {
            (false, _) => (None, values),
            (true, [Value::Object(o), rest @ ..]) => (Some(o), rest),
            _ => return Err(Fail::Type(format!("{} needs an object", self.label))),
        };
        if values.len() != self.parameters.len() {
            return Err(Fail::Type(format!("{} takes {} values, not {}", self.label, self.parameters.len(), values.len())));
        }
        let call = || {
            if let Some(object) = object {
                // SAFETY: two live references.
                if !unsafe { env.instance_of(object.raw(), self.class.object.raw()) } {
                    return Err(Fail::Type(format!("The object of {} must be {}, not {}", self.label, self.class.name, object.class_name()?)));
                }
            }
            // most calls have few arguments, which need no memory of their own
            let (mut few, mut many) = ([jvalue { j: 0 }; 8], Vec::new());
            let args = if values.len() <= few.len() {
                &mut few[..values.len()]
            } else {
                many.resize(values.len(), jvalue { j: 0 });
                &mut many[..]
            };
            for (i, (t, v)) in self.parameters.iter().zip(values).enumerate() {
                args[i] = t.lower(env, v, &|| format!("Argument {} of {}", i + 1, self.label))?;
            }
            let _inside = inside(&self.label);
            // SAFETY: the object is an instance of the class and the values have the types of the descriptor, as was just checked, and
            // `lift` gets a result of its type.
            unsafe { self.result_type().lift(env, result(env, self.raw_call(env, object, args))?) }
        };
        if self.plain { call() } else { framed(env, values.len() + 16, call) }
    }
    /// A constructor gives an object and its descriptor nothing.
    fn result_type(&self) -> &Type {
        static OBJECT: Type = Type::OBJECT;
        if self.kind == Kind::Constructor { &OBJECT } else { &self.result }
    }
    /// # Safety
    /// `object` must be an instance of the class when the member belongs to one, and `args` must be those of the descriptor.
    pub(super) unsafe fn raw_call(&self, env: Env, object: Option<&Reference>, args: &[jvalue]) -> jvalue {
        let (class, letter) = (self.class.object.raw(), self.result.letter());
        let (method, field) = (self.id as jmethodID, self.id as jfieldID);
        let of = object.map_or(class, Reference::raw);
        // SAFETY: by the caller, and the id was found in this class with this descriptor.
        unsafe {
            match self.kind {
                Kind::Method => env.call(letter, of, method, args),
                Kind::StaticMethod => env.call_static(letter, class, method, args),
                Kind::Constructor => jvalue { l: env.new_object(class, method, args) },
                Kind::Super => env.call_nonvirtual(letter, of, class, method, args),
                Kind::Get | Kind::StaticGet => env.get_field(letter, of, field, self.kind == Kind::StaticGet),
                Kind::Set | Kind::StaticSet => {
                    env.set_field(self.parameters[0].letter(), of, field, self.kind == Kind::StaticSet, args[0]);
                    jvalue { j: 0 }
                }
            }
        }
    }

    pub(super) fn id(&self) -> usize {
        self.id
    }
    /// The bits of `java.lang.reflect.Modifier` of a method of an object.
    pub(super) fn modifiers(&self) -> Result<i32> {
        let env = env()?;
        framed(env, 8, || {
            // SAFETY: an instance method of a live class; the reflected one has `getModifiers`, which takes nothing and returns an int.
            unsafe {
                let method = result(env, jvalue { l: env.to_reflected(self.class.object.raw(), self.id as jmethodID) })?.l;
                let get = env.method_id(env.object_class(method), "getModifiers", "()I", false);
                result(env, jvalue { j: 0 })?;
                Ok(result(env, env.call(b'I', method, get, &[]))?.i)
            }
        })
    }
}
