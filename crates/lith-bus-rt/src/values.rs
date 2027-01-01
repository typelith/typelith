//! The values of a message, and the descriptors among them.
use crate::{described, failure};
use lith::{Pinned, Scope, SysError};
use lith_dbus::blocking::blocking;
use lith_dbus::fd::Wake;
use lith_dbus::{sig, wire, Error, Fd, Message, Sig, Value};
use std::collections::VecDeque;

/// Values to send. A container takes its items off the stack, the last one put there last.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct BusValues {
    stack: Vec<Value>,
    fds: Vec<Fd>,
}

impl BusValues {
    pub(crate) fn take(&mut self) -> (Vec<Value>, Vec<Fd>) {
        (std::mem::take(&mut self.stack), std::mem::take(&mut self.fds))
    }

    fn pop(&mut self, count: usize) -> Result<Vec<Value>, SysError> {
        let at = self.stack.len().checked_sub(count).ok_or_else(|| failure(Error::Invalid(format!("{count} values are not there"))))?;
        Ok(self.stack.split_off(at))
    }
}

#[lith::methods]
impl BusValues {
    #[lith(constructor)]
    pub fn new() -> BusValues {
        BusValues::default()
    }

    /// A number of the type `code` (one of `ynqiud`); false when the type cannot hold it.
    pub fn number(&mut self, code: String, value: f64) -> bool {
        fn whole<T: TryFrom<i64>>(value: f64) -> Option<T> {
            // -0 is no integer of D-Bus
            (value.fract() == 0. && value.abs() <= f64::from(u32::MAX) && !(value == 0. && value.is_sign_negative())).then(|| T::try_from(value as i64).ok())?
        }
        let value = match code.as_str() {
            "y" => whole(value).map(Value::Byte),
            "n" => whole(value).map(Value::I16),
            "q" => whole(value).map(Value::U16),
            "i" => whole(value).map(Value::I32),
            "u" => whole(value).map(Value::U32),
            "d" => Some(Value::F64(value)),
            _ => None,
        };
        self.stack.extend(value.clone());
        value.is_some()
    }
    pub fn int64(&mut self, value: i64) {
        self.stack.push(Value::I64(value));
    }
    pub fn uint64(&mut self, value: u64) {
        self.stack.push(Value::U64(value));
    }
    pub fn boolean(&mut self, value: bool) {
        self.stack.push(Value::Bool(value));
    }
    /// A text of the type `code` (`s`, `o` or `g`); false when it is no such text.
    pub fn string(&mut self, code: String, value: String) -> bool {
        let value = match code.as_str() {
            "s" if !value.contains('\0') => Value::Str(value),
            "o" if wire::valid_path(&value) => Value::Path(value),
            "g" if sig::parse(&value).is_ok() => Value::Signature(value),
            _ => return false,
        };
        self.stack.push(value);
        true
    }
    /// An `ay`.
    pub fn bytes(&mut self, value: &[u8]) {
        self.stack.push(Value::Array(Sig::Byte, value.iter().map(|b| Value::Byte(*b)).collect()));
    }
    /// The message gets its own hold of the descriptor, which stays the caller's.
    #[lith(receiver)]
    pub fn fd(this: Pinned<BusValues>, scope: &mut Scope<'_>, fd: Pinned<BusFd>) -> lith::Result<()> {
        let fd = fd.get(scope)?.with(scope, BusFd::open)??;
        this.get(scope)?.with_mut(scope, |v| {
            v.stack.push(Value::Fd(v.fds.len() as u32));
            v.fds.push(fd);
        })
    }
    pub fn array(&mut self, element: String, count: u32) -> Result<(), SysError> {
        let items = self.pop(count as usize)?;
        self.stack.push(Value::Array(Sig::parse_single(&element).map_err(failure)?, items));
        Ok(())
    }
    /// `count` entries, each a key and then its value.
    pub fn dictionary(&mut self, key: String, value: String, count: u32) -> Result<(), SysError> {
        let mut items = self.pop(count as usize * 2)?.into_iter();
        let entries = std::iter::from_fn(|| Some((items.next()?, items.next()?))).collect();
        self.stack.push(Value::Dict(Sig::parse_single(&key).map_err(failure)?, Sig::parse_single(&value).map_err(failure)?, entries));
        Ok(())
    }
    pub fn structure(&mut self, count: u32) -> Result<(), SysError> {
        let fields = self.pop(count as usize)?;
        self.stack.push(Value::Struct(fields));
        Ok(())
    }
    pub fn variant(&mut self) -> Result<(), SysError> {
        let value = self.pop(1)?.remove(0);
        self.stack.push(Value::variant(value));
        Ok(())
    }
}

/// What TypeScript takes from a message, one after the other.
#[derive(Clone)]
enum Item {
    Number(f64),
    Int64(i64),
    Uint64(u64),
    Boolean(bool),
    Text(String),
    Bytes(Vec<u8>),
    Count(u32),
    Fd(Fd),
}

fn flatten(value: Value, fds: &[Fd], out: &mut VecDeque<Item>) -> lith_dbus::Result<()> {
    out.push_back(match value {
        Value::Byte(v) => Item::Number(v.into()),
        Value::I16(v) => Item::Number(v.into()),
        Value::U16(v) => Item::Number(v.into()),
        Value::I32(v) => Item::Number(v.into()),
        Value::U32(v) => Item::Number(v.into()),
        Value::F64(v) => Item::Number(v),
        Value::I64(v) => Item::Int64(v),
        Value::U64(v) => Item::Uint64(v),
        Value::Bool(v) => Item::Boolean(v),
        Value::Str(v) | Value::Path(v) | Value::Signature(v) => Item::Text(v),
        Value::Fd(i) => Item::Fd(fds.get(i as usize).cloned().ok_or_else(|| Error::Wire(format!("descriptor {i} did not come with the message")))?),
        // its signature, then its value
        Value::Variant(v) => {
            out.push_back(Item::Text(v.sig().to_string()));
            return flatten(*v, fds, out);
        }
        Value::Array(Sig::Byte, items) => Item::Bytes(items.iter().map(|v| if let Value::Byte(b) = v { *b } else { unreachable!("an array of bytes") }).collect()),
        Value::Array(_, items) => {
            out.push_back(Item::Count(items.len() as u32));
            return items.into_iter().try_for_each(|v| flatten(v, fds, out));
        }
        Value::Dict(_, _, entries) => {
            out.push_back(Item::Count(entries.len() as u32));
            return entries.into_iter().try_for_each(|(k, v)| flatten(k, fds, out).and_then(|()| flatten(v, fds, out)));
        }
        // the signature says how many
        Value::Struct(fields) => return fields.into_iter().try_for_each(|v| flatten(v, fds, out)),
    });
    Ok(())
}

/// A message that came, or the error a call ended with. Descriptors that nobody takes are closed with it.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct BusMessage {
    message: Message,
    items: VecDeque<Item>,
}

impl BusMessage {
    /// A body that cannot be read makes an error of the message.
    pub(crate) fn new(message: Message) -> BusMessage {
        match message.values() {
            Ok(values) => BusMessage::of(message, values),
            Err(e) => BusMessage::error(e),
        }
    }

    pub(crate) fn of(mut message: Message, values: Vec<Value>) -> BusMessage {
        let (mut items, fds) = (VecDeque::new(), std::mem::take(&mut message.fds));
        message.body = Vec::new();
        match values.into_iter().try_for_each(|v| flatten(v, &fds, &mut items)) {
            Ok(()) => BusMessage { message, items },
            Err(e) => BusMessage::error(e),
        }
    }

    pub(crate) fn error(e: Error) -> BusMessage {
        let (name, text) = described(e);
        let message = Message { error_name: Some(name), ..Message::default() };
        BusMessage { message, items: VecDeque::from([Item::Text(text)]) }
    }

    fn next<T>(&mut self, pick: impl FnOnce(Item) -> Option<T>) -> Result<T, SysError> {
        self.items.pop_front().and_then(pick).ok_or_else(|| failure(Error::Wire("the values are not those of the signature".into())))
    }
}

macro_rules! items {
    ($($name:ident: $kind:ident -> [$($t:tt)+]),+) => {
        #[lith::methods]
        impl BusMessage {
            $(pub fn $name(&mut self) -> Result<$($t)+, SysError> {
                self.next(|item| if let Item::$kind(v) = item { Some(v) } else { None })
            })+
        }
    };
}
items!(number: Number -> [f64], int64: Int64 -> [i64], uint64: Uint64 -> [u64], boolean: Boolean -> [bool], string: Text -> [String], bytes: Bytes -> [Vec<u8>], count: Count -> [u32]);

#[lith::methods]
impl BusMessage {
    /// The same values once more, for another reader.
    pub fn copy(&self) -> BusMessage {
        self.clone()
    }
    pub fn fd(&mut self) -> Result<BusFd, SysError> {
        self.next(|item| if let Item::Fd(fd) = item { Some(BusFd::new(fd)) } else { None })
    }
    /// The name of the error that the message is; its text is the first value.
    pub fn error_name(&self) -> Option<String> {
        self.message.error_name.clone()
    }
    pub fn sender(&self) -> String {
        self.message.sender.clone().unwrap_or_default()
    }
    pub fn path(&self) -> String {
        self.message.path.clone().unwrap_or_default()
    }
    pub fn interface(&self) -> String {
        self.message.interface.clone().unwrap_or_default()
    }
    pub fn member(&self) -> String {
        self.message.member.clone().unwrap_or_default()
    }
    pub fn signature(&self) -> String {
        self.message.signature.clone()
    }
}

/// An open descriptor and its owner: it is closed by `close`, or with the object.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct BusFd {
    fd: Option<Fd>,
    /// Made by the first read
    wake: Option<Wake>,
}

impl BusFd {
    fn new(fd: Fd) -> BusFd {
        BusFd { fd: Some(fd), wake: None }
    }
    fn open(&self) -> Result<Fd, SysError> {
        self.fd.clone().ok_or_else(|| failure(Error::Invalid("the descriptor is closed".into())))
    }
}

#[lith::methods]
impl BusFd {
    /// An own descriptor for the file that `number` names in this process.
    pub fn duplicate(number: i32) -> Result<BusFd, SysError> {
        Fd::duplicate(number).map(BusFd::new).map_err(failure)
    }
    /// The reading end, then the writing end.
    pub fn pipe() -> Result<Vec<BusFd>, SysError> {
        let (reader, writer) = Fd::pipe().map_err(failure)?;
        Ok(vec![BusFd::new(reader), BusFd::new(writer)])
    }
    /// -1 once closed.
    pub fn number(&self) -> i32 {
        self.fd.as_ref().map_or(-1, Fd::number)
    }
    /// Up to `max` bytes, at least one; none at the end.
    #[lith(receiver)]
    pub fn read(this: Pinned<BusFd>, scope: &mut Scope<'_>, max: u32, completion: lith::__native::StaticCompletion) -> lith::Result<lith::Promise<Vec<u8>>> {
        let (fd, wake) = this.get(scope)?.with_mut(scope, |f| -> Result<_, SysError> {
            let wake = match &f.wake {
                Some(wake) => wake.clone(),
                None => f.wake.insert(Wake::new().map_err(failure)?).clone(),
            };
            Ok((f.open()?, wake))
        })??;
        completion.scalar(scope, async move { blocking(move || fd.read(max as usize, &wake)).await.map_err(|e| failure(e).into()) })
    }
    #[lith(receiver)]
    pub fn write(this: Pinned<BusFd>, scope: &mut Scope<'_>, data: Vec<u8>, completion: lith::__native::StaticCompletion) -> lith::Result<lith::Promise<()>> {
        let fd = this.get(scope)?.with(scope, BusFd::open)??;
        completion.scalar(scope, async move { blocking(move || fd.write(&data)).await.map_err(|e| failure(e).into()) })
    }
    pub fn close(&mut self) -> Result<(), SysError> {
        self.fd = None;
        self.wake.take().map_or(Ok(()), |wake| wake.wake().map_err(failure))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_taken_only_by_a_type_that_holds_it() {
        let mut v = BusValues::new();
        for (code, value, fits) in [("y", 255., true), ("y", 256., false), ("n", -32768., true), ("q", -1., false), ("i", 0.5, false), ("i", -0., false),
            ("u", 4294967295., true), ("u", f64::NAN, false), ("i", f64::INFINITY, false), ("d", f64::INFINITY, true), ("x", 1., false)] {
            assert_eq!(v.number(code.into(), value), fits, "{code} {value}");
        }
        assert_eq!(v.take().0, [Value::Byte(255), Value::I16(-32768), Value::U32(4294967295), Value::F64(f64::INFINITY)]);
    }

    #[test]
    fn a_container_takes_its_items_from_the_stack_and_a_message_gives_them_in_the_same_order() {
        let mut v = BusValues::new();
        v.boolean(true);
        assert!(v.string("s".into(), "k".into()) && v.string("s".into(), "text".into()) && !v.string("o".into(), "text".into()));
        v.variant().unwrap();
        v.dictionary("s".into(), "v".into(), 1).unwrap();
        v.array("s".into(), 0).unwrap();
        v.bytes(b"ab");
        v.structure(2).unwrap();
        assert!(v.array("s".into(), 4).is_err(), "more than there is");
        let (values, _) = v.take();
        let message = Message::signal("/", "a.b", "C").with_values(&values).unwrap();
        assert_eq!(message.signature, "ba{sv}(asay)");
        let mut m = BusMessage::new(message);
        assert!(m.copy().number().is_err(), "the first value is no number");
        assert!(m.boolean().unwrap());
        assert_eq!((m.count().unwrap(), m.string().unwrap(), m.string().unwrap(), m.string().unwrap()), (1, "k".into(), "s".into(), "text".into()));
        assert_eq!((m.count().unwrap(), m.bytes().unwrap()), (0, b"ab".to_vec()));
        assert!(m.count().is_err(), "nothing is left");
    }
}
