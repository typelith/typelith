//! Objects, and values on their way.
use crate::calls::{elsewhere, inside};
use crate::failure;
use crate::types::{ComInterface, ComType};
use lith::__native::StaticCompletion;
use lith::{Any, Error, Managed, Pinned, Promise, Scope};
use lith_core::com::runtime::{self, Reference};
use lith_core::com::{Fail, Value};
use std::collections::VecDeque;

/// A queue of values. An array takes its items from the end, where they were put last.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ComValues {
    items: VecDeque<Value>,
    failed: bool,
}

impl ComValues {
    pub(crate) fn of(items: impl IntoIterator<Item = Value>) -> ComValues {
        ComValues { items: items.into_iter().collect(), failed: false }
    }
    pub(crate) fn take_all(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.items).into()
    }
    /// The values of a call, or what Windows says of its failure.
    pub(crate) fn outcome(result: lith_core::com::Result<Vec<Value>>) -> Result<ComValues, Error> {
        match result {
            Ok(v) => Ok(ComValues::of(v)),
            Err(Fail::Result(code, text)) => Ok(ComValues { failed: true, ..ComValues::of([Value::Number(code.into()), Value::Text(text.encode_utf16().collect())]) }),
            Err(e) => Err(failure(e)),
        }
    }
    pub(crate) fn one(&mut self) -> Result<Value, Error> {
        self.items.pop_front().ok_or_else(|| Error::Message("lith: com: no value is left".into()))
    }
    fn next<T>(&mut self, pick: impl FnOnce(Value) -> Option<T>) -> Result<T, Error> {
        self.one().and_then(|v| pick(v).ok_or_else(|| Error::Message("lith: com: the value is of another kind".into())))
    }
}

#[lith::methods]
impl ComValues {
    #[lith(constructor)]
    pub fn new() -> ComValues {
        ComValues::default()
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
    /// Of an integer without a sign, and of an address, the bits.
    pub fn put_long(&mut self, value: i64) {
        self.items.push_back(Value::Long(value));
    }
    pub fn put_text(&mut self, value: &[u16]) {
        self.items.push_back(Value::Text(value.to_vec()));
    }
    pub fn put_bytes(&mut self, value: &[u8]) {
        self.items.push_back(Value::Bytes(value.to_vec()));
    }
    #[lith(receiver)]
    pub fn put_object(this: Pinned<ComValues>, scope: &mut Scope<'_>, object: Pinned<ComObject>) -> lith::Result<()> {
        let object = object.get(scope)?.with(scope, ComObject::open)??;
        this.get(scope)?.with_mut(scope, |v| v.items.push_back(Value::Object(object)))
    }
    /// A list of the last `count` values.
    pub fn put_list(&mut self, count: u32) -> Result<(), Error> {
        let at = self.items.len().checked_sub(count as usize).ok_or_else(|| Error::Message(format!("lith: com: {count} values are not there")))?;
        let items = self.items.split_off(at);
        self.items.push_back(Value::List(items.into()));
        Ok(())
    }

    /// The call ended with an HRESULT that says failure, and the values are its number and its text.
    #[lith::fast]
    pub fn failed(&self) -> bool {
        self.failed
    }
    /// What the next value is: 0 nothing or null, 1 a boolean, 2 a number, 3 a long, 4 a text, 5 bytes, 6 an object, 7 a list.
    #[lith::fast]
    pub fn kind(&self) -> u32 {
        match self.items.front() {
            None | Some(Value::Null) => 0,
            Some(Value::Boolean(_)) => 1,
            Some(Value::Number(_)) => 2,
            Some(Value::Long(_)) => 3,
            Some(Value::Text(_)) => 4,
            Some(Value::Bytes(_)) => 5,
            Some(Value::Object(_)) => 6,
            Some(Value::List(_)) => 7,
        }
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
    pub fn text(this: Pinned<ComValues>, scope: &mut Scope<'_>) -> lith::Result<Pinned<lith_core::kernel::String>> {
        let units = this.get(scope)?.with_mut(scope, |v| v.next(|v| if let Value::Text(v) = v { Some(v) } else { None }))??;
        let text: Managed<'_, _> = lith_core::kernel::String::from_utf16(scope, &units)?;
        text.pin()
    }
    pub fn bytes(&mut self) -> Result<Vec<u8>, Error> {
        self.next(|v| if let Value::Bytes(v) = v { Some(v) } else { None })
    }
    pub fn object(&mut self) -> Result<ComObject, Error> {
        self.next(|v| if let Value::Object(v) = v { Some(ComObject::new(v)) } else { None })
    }
    /// How many items the list has, which are the next values.
    pub fn list(&mut self) -> Result<u32, Error> {
        let items = self.next(|v| if let Value::List(v) = v { Some(v) } else { None })?;
        let count = items.len() as u32;
        for item in items.into_iter().rev() {
            self.items.push_front(item);
        }
        Ok(count)
    }
}

/// An object, which the program holds until `close`, or until this one is collected.
#[lith::class]
#[repr(C)]
pub struct ComObject {
    reference: Option<Reference>,
}
impl ComObject {
    pub(crate) fn new(reference: Reference) -> ComObject {
        ComObject { reference: Some(reference) }
    }
    pub(crate) fn open(&self) -> Result<Reference, Error> {
        self.reference.clone().ok_or_else(|| Error::Type { expected: "", actual: "The object is closed".into() })
    }
}
#[lith::methods]
impl ComObject {
    /// The object for the one value, of a type.
    pub fn make(scope: &mut Scope<'_>, values: Pinned<ComValues>, of: Pinned<ComType>) -> lith::Result<ComObject> {
        let (value, of) = (values.get(scope)?.with_mut(scope, ComValues::one)??, ComType::get(scope, &of)?);
        Reference::make(&of, &value).map(ComObject::new).map_err(failure)
    }
    /// The object at an address that a function gave, or nothing for 0.
    pub fn at(scope: &mut Scope<'_>, address: u64, owned: bool, of: Pinned<ComType>) -> lith::Result<Option<ComObject>> {
        let of = ComType::get(scope, &of)?;
        Reference::at(address, owned, &of).map(|o| o.map(ComObject::new)).map_err(failure)
    }
    /// An object of a class of classic COM. `receive`: see `ComMember.call`.
    pub fn create(scope: &mut Scope<'_>, clsid: String, context: u32, of: Pinned<ComInterface>, values: Pinned<ComValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let of = ComInterface::of_program(scope, &of)?;
        inside(scope, &values, &receive, || runtime::create(&clsid, context, &of).map(|o| vec![Value::Object(o)]))
    }
    pub fn create_elsewhere(scope: &mut Scope<'_>, clsid: String, context: u32, of: Pinned<ComInterface>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let of = ComInterface::of_program(scope, &of)?;
        elsewhere(scope, main, completion, move || runtime::create(&clsid, context, &of).map(|o| vec![Value::Object(o)]), ComValues::outcome)
    }
    /// The object as a value of a type. `receive`: see `ComMember.call`.
    #[lith(receiver)]
    pub fn convert(this: Pinned<ComObject>, scope: &mut Scope<'_>, of: Pinned<ComType>, values: Pinned<ComValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let (object, of) = (this.get(scope)?.with(scope, ComObject::open)??, ComType::get(scope, &of)?);
        inside(scope, &values, &receive, || object.convert(&of).map(|v| vec![v]))
    }
    #[lith(receiver)]
    pub fn convert_elsewhere(this: Pinned<ComObject>, scope: &mut Scope<'_>, of: Pinned<ComType>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let (object, of) = (this.get(scope)?.with(scope, ComObject::open)??, ComType::get(scope, &of)?);
        elsewhere(scope, main, completion, move || object.convert(&of).map(|v| vec![v]), ComValues::outcome)
    }
    #[lith(receiver)]
    pub fn is_same(this: Pinned<ComObject>, scope: &mut Scope<'_>, other: Pinned<ComObject>) -> lith::Result<bool> {
        let (a, b) = (this.get(scope)?.with(scope, ComObject::open)??, other.get(scope)?.with(scope, ComObject::open)??);
        a.is_same(&b).map_err(failure)
    }
    pub fn address(&self) -> Result<u64, Error> {
        self.open().map(|o| o.address())
    }
    pub fn class_name(&self) -> Result<String, Error> {
        self.open()?.class_name().map_err(failure)
    }
    /// What its `ToString` says, or nothing when it has none.
    #[lith(receiver)]
    pub fn text(this: Pinned<ComObject>, scope: &mut Scope<'_>, values: Pinned<ComValues>, receive: Pinned<Any>) -> lith::Result<()> {
        let object = this.get(scope)?.with(scope, ComObject::open)??;
        inside(scope, &values, &receive, || object.text().map(|t| t.map(Value::Text).into_iter().collect()))
    }
    /// The values of an operation when it ends, on any thread. `main`: it belongs to the thread with the message loop.
    #[lith(receiver)]
    pub fn finish(this: Pinned<ComObject>, scope: &mut Scope<'_>, of: Pinned<ComType>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let (object, of) = (this.get(scope)?.with(scope, ComObject::open)??, ComType::get(scope, &of)?);
        answer(scope, completion, |done| runtime::finish(&object, &of, main, done))
    }
    /// Has an operation call `handler` while it goes on. `main`: as with `finish`.
    #[lith(receiver)]
    pub fn progress(this: Pinned<ComObject>, scope: &mut Scope<'_>, of: Pinned<ComType>, handler: Pinned<ComObject>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let (object, of, handler) = (this.get(scope)?.with(scope, ComObject::open)??, ComType::get(scope, &of)?, handler.get(scope)?.with(scope, ComObject::open)??);
        answer(scope, completion, |done| runtime::progress(&object, &of, handler, main, done))
    }
    #[lith(receiver)]
    pub fn cancel(this: Pinned<ComObject>, scope: &mut Scope<'_>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<ComValues>> {
        let object = this.get(scope)?.with(scope, ComObject::open)??;
        answer(scope, completion, |done| runtime::cancel(&object, main, done))
    }
    pub fn close(&mut self) {
        self.reference = None;
    }
}

/// What an operation says to a question, on any thread.
fn answer(scope: &mut Scope<'_>, completion: StaticCompletion, ask: impl FnOnce(runtime::Done)) -> lith::Result<Promise<ComValues>> {
    let (say, said) = tokio::sync::oneshot::channel();
    ask(Box::new(move |result| drop(say.send(result))));
    completion.scalar(scope, async move { ComValues::outcome(said.await.unwrap_or_else(|_| Err(Fail::Missing("The operation was given up without an end".into())))) })
}
