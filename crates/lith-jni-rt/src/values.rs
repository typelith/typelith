//! Objects, and values on their way.
use crate::failure;
use lith::__native::StaticCompletion;
use lith::{Any, Error, Managed, Pinned, Promise, Scope};
use lith_core::jni::callback;
use lith_core::jni::member::Member;
use lith_core::jni::value::{convert, make, Value};
use lith_core::jni::vm::{Fail, Reference, Thrown};
use lith_core::kernel::lend;
use std::collections::VecDeque;
use std::sync::Arc;

/// A queue of values, and the member that they are for. An array takes its items from the end, where they were put last. One serves many
/// calls of its member, and a call makes no other object and allocates nothing that stays.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct JniValues {
    items: VecDeque<Value>,
    threw: bool,
    member: Option<Arc<Member>>,
}

impl JniValues {
    pub(crate) fn of(items: impl IntoIterator<Item = Value>) -> JniValues {
        JniValues { items: items.into_iter().collect(), ..JniValues::default() }
    }
    pub(crate) fn for_member(member: Arc<Member>) -> JniValues {
        JniValues { member: Some(member), ..JniValues::default() }
    }
    /// What a call needs, which it gives back: one that is going on has these values for itself.
    fn start(&mut self) -> Result<(Arc<Member>, VecDeque<Value>), Error> {
        let member = self.member.take().ok_or_else(|| Error::Message("lith: jni: the values are for no member".into()))?;
        Ok((member, std::mem::take(&mut self.items)))
    }
    /// Calls `member` with `items`, and has the result then and both for the next call.
    fn finish(&mut self, member: Arc<Member>, mut items: VecDeque<Value>, call: impl FnOnce(&Member, &[Value]) -> lith_core::jni::vm::Result<Value>) -> Result<(), Error> {
        let result = call(&member, items.make_contiguous());
        self.member = Some(member);
        items.clear();
        match result {
            Ok(value) => items.push_back(value),
            Err(Fail::Java(t)) => (items, self.threw) = (JniValues::thrown(t).items, true),
            Err(fail) => return Err(failure(fail)),
        }
        self.items = items;
        Ok(())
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
    /// Values for another call of the same member, while this one is in use.
    pub fn another(&self) -> JniValues {
        JniValues { member: self.member.clone(), ..JniValues::default() }
    }
    /// Ready for the next call, also after one that failed half way.
    #[lith::fast]
    pub fn clear(&mut self) {
        self.items.clear();
        self.threw = false;
    }
    /// Calls the member on this thread. This has the object, when the member belongs to one, and the arguments; then it has the result.
    /// While Java calls back on this thread, `receive` is called with the ticket of each call (`JniInbox`).
    #[lith(receiver)]
    pub fn call(this: Managed<'_, JniValues>, scope: &mut Scope<'_>, receive: Managed<'_, Any>) -> lith::Result<()> {
        let (member, items) = this.with_mut(scope, JniValues::start)??;
        let mut done = JniValues::default();
        let result = done.finish(member, items, |member, values| lend(scope, &receive, || member.call(values)));
        this.with_mut(scope, |v| *v = done)?;
        result
    }
    /// As [`JniValues::call`], and does nothing when Java can call back, which an entry of this kind does not allow.
    #[lith::fast]
    pub fn call_alone(&mut self) -> Result<bool, Error> {
        if callback::can_call() {
            return Ok(false);
        }
        let (member, items) = self.start()?;
        self.finish(member, items, |member, values| member.call(values))?;
        Ok(true)
    }
    /// The same on another thread, which may block: one of the pool, or the main thread of Android.
    #[lith(receiver)]
    pub fn call_elsewhere(this: Managed<'_, JniValues>, scope: &mut Scope<'_>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<JniValues>> {
        let (member, items) = this.with_mut(scope, JniValues::start)??;
        this.with_mut(scope, |v| v.member = Some(member.clone()))?;
        let arguments = Vec::from(items);
        completion.scalar(scope, async move {
            let result = if main {
                let (done, result) = tokio::sync::oneshot::channel();
                callback::on_main(move || drop(done.send(member.call(&arguments)))).map_err(failure)?;
                result.await.map_err(|_| Error::Message("The main thread did not run the call".into()))?
            } else {
                lith_core::exec::shared_runtime().spawn_blocking(move || member.call(&arguments)).await.map_err(|e| Error::Message(format!("lith: jni: {e}")))?
            };
            JniValues::outcome(result)
        })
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
    pub fn put_object(this: Managed<'_, JniValues>, scope: &mut Scope<'_>, object: Managed<'_, JniObject>) -> lith::Result<()> {
        let object = object.with(scope, JniObject::open)??;
        this.with_mut(scope, |v| v.items.push_back(Value::Object(object)))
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
    pub fn text(this: Managed<'_, JniValues>, scope: &mut Scope<'_>) -> lith::Result<Pinned<lith_core::kernel::String>> {
        let units = this.with_mut(scope, |v| v.next(|v| if let Value::Text(v) = v { Some(v) } else { None }))??;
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
    pub fn make(scope: &mut Scope<'_>, values: Managed<'_, JniValues>, descriptor: String) -> lith::Result<JniObject> {
        let value = values.with_mut(scope, JniValues::one)??;
        make(&descriptor, &value).map(JniObject::new).map_err(failure)
    }
    /// The object as a value of the type of a descriptor.
    pub fn convert(&self, descriptor: String) -> Result<JniValues, Error> {
        convert(&self.open()?, &descriptor).map(|v| JniValues::of([v])).map_err(failure)
    }
    #[lith(receiver)]
    pub fn is_same(this: Managed<'_, JniObject>, scope: &mut Scope<'_>, other: Managed<'_, JniObject>) -> lith::Result<bool> {
        let (a, b) = (this.with(scope, JniObject::open)??, other.with(scope, JniObject::open)??);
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
