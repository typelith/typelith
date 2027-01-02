//! Objects, and values on their way.
use crate::failure;
use lith::{Error, Managed, Pinned, Scope};
use lith_core::jni::value::{convert, make, Value};
use lith_core::jni::vm::{Fail, Reference, Thrown};
use std::collections::VecDeque;

/// A queue of values. An array takes its items from the end, where they were put last.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct JniValues {
    items: VecDeque<Value>,
    threw: bool,
}

impl JniValues {
    pub(crate) fn of(items: impl IntoIterator<Item = Value>) -> JniValues {
        JniValues { items: items.into_iter().collect(), threw: false }
    }
    pub(crate) fn take_all(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.items).into()
    }
    /// The value of a call, or the exception of Java: the object, its class, its message or null, and its stack.
    pub(crate) fn outcome(result: lith_core::jni::vm::Result<Value>) -> Result<JniValues, Error> {
        match result {
            Ok(v) => Ok(JniValues::of([v])),
            Err(Fail::Java(t)) => Ok(JniValues { threw: true, ..JniValues::thrown(t) }),
            Err(e) => Err(failure(e)),
        }
    }
    fn thrown(t: Thrown) -> JniValues {
        JniValues::of([Value::Object(t.object), Value::Text(t.class.encode_utf16().collect()), t.message.map_or(Value::Null, Value::Text), Value::Text(t.stack)])
    }
    pub(crate) fn one(&mut self) -> Result<Value, Error> {
        self.items.pop_front().ok_or_else(|| Error::Message("lith: jni: no value is left".into()))
    }
    fn next<T>(&mut self, pick: impl FnOnce(Value) -> Option<T>) -> Result<T, Error> {
        self.one().and_then(|v| pick(v).ok_or_else(|| Error::Message("lith: jni: the value is of another kind".into())))
    }
}

#[lith::methods]
impl JniValues {
    #[lith(constructor)]
    pub fn new() -> JniValues {
        JniValues::default()
    }
    #[lith::fast]
    pub fn put_null(&mut self) {
        self.items.push_back(Value::Null);
    }
    #[lith::fast]
    pub fn put_boolean(&mut self, value: bool) {
        self.items.push_back(Value::Boolean(value));
    }
    #[lith::fast]
    pub fn put_number(&mut self, value: f64) {
        self.items.push_back(Value::Number(value));
    }
    pub fn put_long(&mut self, value: i64) {
        self.items.push_back(Value::Long(value));
    }
    pub fn put_text(&mut self, value: &[u16]) {
        self.items.push_back(Value::Text(value.to_vec()));
    }
    pub fn put_elements(&mut self, value: &[u8]) {
        self.items.push_back(Value::Elements(value.to_vec()));
    }
    #[lith(receiver)]
    pub fn put_object(this: Pinned<JniValues>, scope: &mut Scope<'_>, object: Pinned<JniObject>) -> lith::Result<()> {
        let object = object.get(scope)?.with(scope, JniObject::open)??;
        this.get(scope)?.with_mut(scope, |v| v.items.push_back(Value::Object(object)))
    }
    /// An array of the last `count` values.
    pub fn put_list(&mut self, count: u32) -> Result<(), Error> {
        let at = self.items.len().checked_sub(count as usize).ok_or_else(|| Error::Message(format!("lith: jni: {count} values are not there")))?;
        let items = self.items.split_off(at);
        self.items.push_back(Value::List(items.into()));
        Ok(())
    }

    /// The call ended with an exception, and the values are those of the exception.
    #[lith::fast]
    pub fn threw(&self) -> bool {
        self.threw
    }
    /// Takes the next value if it is null.
    #[lith::fast]
    pub fn take_null(&mut self) -> bool {
        let null = matches!(self.items.front(), Some(Value::Null));
        if null {
            self.items.pop_front();
        }
        null
    }
    #[lith::fast]
    pub fn boolean(&mut self) -> Result<bool, Error> {
        self.next(|v| if let Value::Boolean(v) = v { Some(v) } else { None })
    }
    #[lith::fast]
    pub fn number(&mut self) -> Result<f64, Error> {
        self.next(|v| if let Value::Number(v) = v { Some(v) } else { None })
    }
    pub fn long(&mut self) -> Result<i64, Error> {
        self.next(|v| if let Value::Long(v) = v { Some(v) } else { None })
    }
    #[lith(receiver)]
    pub fn text(this: Pinned<JniValues>, scope: &mut Scope<'_>) -> lith::Result<Pinned<lith_core::kernel::String>> {
        let units = this.get(scope)?.with_mut(scope, |v| v.next(|v| if let Value::Text(v) = v { Some(v) } else { None }))??;
        let text: Managed<'_, _> = lith_core::kernel::String::from_utf16(scope, &units)?;
        text.pin()
    }
    pub fn elements(&mut self) -> Result<Vec<u8>, Error> {
        self.next(|v| if let Value::Elements(v) = v { Some(v) } else { None })
    }
    pub fn object(&mut self) -> Result<JniObject, Error> {
        self.next(|v| if let Value::Object(v) = v { Some(JniObject::new(v)) } else { None })
    }
    /// How many items the array has, which are the next values.
    pub fn list(&mut self) -> Result<u32, Error> {
        let items = self.next(|v| if let Value::List(v) = v { Some(v) } else { None })?;
        let count = items.len() as u32;
        for item in items.into_iter().rev() {
            self.items.push_front(item);
        }
        Ok(count)
    }
}

/// A Java object. Java can collect it after `close`, or after this one is collected, unless it has other uses for it.
#[lith::class]
#[repr(C)]
pub struct JniObject {
    reference: Option<Reference>,
}
impl JniObject {
    pub(crate) fn new(reference: Reference) -> JniObject {
        JniObject { reference: Some(reference) }
    }
    pub(crate) fn open(&self) -> Result<Reference, Error> {
        self.reference.clone().ok_or_else(|| Error::Type { expected: "", actual: "The Java object is closed".into() })
    }
}
#[lith::methods]
impl JniObject {
    /// The object for the one value, of the type of a descriptor.
    pub fn make(scope: &mut Scope<'_>, values: Pinned<JniValues>, descriptor: String) -> lith::Result<JniObject> {
        let value = values.get(scope)?.with_mut(scope, JniValues::one)??;
        make(&descriptor, &value).map(JniObject::new).map_err(failure)
    }
    /// The object as a value of the type of a descriptor.
    pub fn convert(&self, descriptor: String) -> Result<JniValues, Error> {
        convert(&self.open()?, &descriptor).map(|v| JniValues::of([v])).map_err(failure)
    }
    #[lith(receiver)]
    pub fn is_same(this: Pinned<JniObject>, scope: &mut Scope<'_>, other: Pinned<JniObject>) -> lith::Result<bool> {
        let (a, b) = (this.get(scope)?.with(scope, JniObject::open)??, other.get(scope)?.with(scope, JniObject::open)??);
        a.same(&b).map_err(failure)
    }
    pub fn class_name(&self) -> Result<String, Error> {
        self.open()?.class_name().map_err(failure)
    }
    /// What an exception says of itself, as after a call that threw.
    pub fn exception(&self) -> Result<JniValues, Error> {
        self.open()?.thrown().map(JniValues::thrown).map_err(failure)
    }
    pub fn close(&mut self) {
        self.reference = None;
    }
}
