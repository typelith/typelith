//! Objects that Windows calls: the tables of their interfaces, and the collections that arrays and maps of the program become.
use super::callee::{Head, Places, Registers};
use super::metadata::{self, Found};
use super::runtime::Reference;
use super::shape::{generic, Given, Method, Shape, Way, COLLECTIONS};
use super::types::Type;
use super::value::{read, read_items, word, write_items, Frame};
use super::{Fail, Result, Value};
use super::abi::{Guid, E_BOUNDS, E_FAIL, E_NOINTERFACE, E_NOTIMPL, E_POINTER, IID_IAGILE_OBJECT, IID_IINSPECTABLE, IID_IUNKNOWN, S_OK};
use std::ffi::c_void;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use windows_core::{IUnknown, Interface, HRESULT};

/// What a method does: the values of the arguments in, the result and what is written through pointers out.
pub(super) trait Answers: Send + Sync {
    fn answer(&self, table: usize, method: usize, values: Vec<Value>) -> super::Answer;
}
struct Callable { method: Method, places: Places }
/// An interface. A method that is not there answers that it is not implemented.
pub(super) struct Table { ids: Vec<Guid>, first: usize, entries: Vec<usize>, methods: Vec<Option<Callable>> }
/// More methods than any interface of classic COM has that a program could implement
const LONGEST: usize = 256;
impl Table {
    pub fn of(ids: Vec<Guid>, first: usize, methods: Vec<Option<Method>>) -> Result<Table> {
        let base = [query_interface as *const () as usize, add_ref as *const () as usize, release as *const () as usize, no_interfaces as *const () as usize, class_name as *const () as usize, trust as *const () as usize];
        let mut entries = base[..first].to_vec();
        let methods = methods.into_iter().enumerate().map(|(i, m)| {
            let Some(m) = m else {
                entries.push(not_implemented as *const () as usize);
                return Ok(None);
            };
            let refused = |why: String| Fail::Type(format!("{} cannot have a function: {why}", m.label));
            if let Some(n) = m.arguments.iter().position(|a| matches!(a.way, Way::Items { count: None, .. })) {
                return Err(refused(format!("argument {} needs `size`, the number of the argument that has its length", n + 1)));
            }
            let places = Places::of(&m.machine(), super::callee::HOST).map_err(refused)?;
            entries.push(places.entry(first + i).ok_or_else(|| Fail::Type(format!("An interface with more than {} methods is not supported", super::callee::ENTRIES)))?);
            Ok(Some(Callable { method: m, places }))
        }).collect::<Result<_>>()?;
        // nothing says how many methods an interface of classic COM has, and its callers call those that the program left out
        if first == 3 { entries.resize(entries.len().max(LONGEST), not_implemented as *const () as usize); }
        Ok(Table { ids, first, entries, methods })
    }
}

#[repr(C)]
struct Face { head: Head, object: *const Object, number: usize }
/// COM objects start with a single owning reference. Only the last release
/// needs to acquire the preceding writes before destroying the object.
#[repr(transparent)]
struct RefCount(std::sync::atomic::AtomicU32);

impl RefCount {
    fn new() -> Self { Self(std::sync::atomic::AtomicU32::new(1)) }

    fn retain(&self) -> u32 {
        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
    }

    fn release(&self) -> u32 {
        use std::sync::atomic::{fence, Ordering};
        let left = self.0.fetch_sub(1, Ordering::Release) - 1;
        if left == 0 { fence(Ordering::Acquire); }
        left
    }
}

struct Object { count: RefCount, faces: Box<[Face]>, tables: Arc<[Table]>, answers: Box<dyn Answers> }

/// A new object.
pub(super) fn object(tables: Arc<[Table]>, answers: Box<dyn Answers>) -> Result<Reference> {
    let faces = tables.iter().enumerate().map(|(number, t)| Face { head: Head { table: t.entries.as_ptr(), handler: called }, object: std::ptr::null(), number }).collect();
    let object = Box::into_raw(Box::new(Object { count: RefCount::new(), faces, tables, answers }));
    // SAFETY: nobody else has it yet. The first interface stands for the object, with the one reference that it starts with.
    unsafe {
        for face in &mut (*object).faces { face.object = object; }
        Reference::new(IUnknown::from_raw((&raw const (*object).faces[0]).cast_mut().cast()))
    }
}
/// # Safety
/// `this` must be an interface of a live object of ours.
unsafe fn face<'a>(this: *mut c_void) -> (&'a Face, &'a Object) {
    // SAFETY: by the caller.
    unsafe {
        let face = &*this.cast::<Face>();
        (face, &*face.object)
    }
}
unsafe extern "system" fn query_interface(this: *mut c_void, id: *const Guid, out: *mut *mut c_void) -> i32 {
    if out.is_null() || id.is_null() { return E_POINTER }
    // SAFETY: COM passes a live object and two good addresses.
    unsafe {
        let ((_, o), id) = (face(this), *id);
        let plain = id == IID_IUNKNOWN || id == IID_IAGILE_OBJECT || id == IID_IINSPECTABLE && o.tables[0].first == 6;
        let found = if plain { Some(0) } else { o.tables.iter().position(|t| t.ids.contains(&id)) };
        *out = found.map_or(std::ptr::null_mut(), |i| (&raw const o.faces[i]).cast_mut().cast());
        if found.is_none() { return E_NOINTERFACE }
        o.count.retain();
    }
    S_OK
}
unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
    // SAFETY: COM passes a live object.
    unsafe { face(this) }.1.count.retain()
}
unsafe extern "system" fn release(this: *mut c_void) -> u32 {
    // SAFETY: COM passes a live object, and gives up one reference. Without any nobody has the object.
    unsafe {
        let o = face(this).1;
        let left = o.count.release();
        if left == 0 { drop(Box::from_raw(std::ptr::from_ref(o).cast_mut())) }
        left
    }
}
/// It reads no argument, so it can stand for a method with any. Its caller takes them off the stack.
unsafe extern "system" fn not_implemented(_: *mut c_void) -> i32 { E_NOTIMPL }
unsafe extern "system" fn no_interfaces(_: *mut c_void, count: *mut u32, ids: *mut *mut Guid) -> i32 {
    if count.is_null() || ids.is_null() { return E_POINTER }
    // SAFETY: two places for results.
    unsafe { (*count, *ids) = (0, std::ptr::null_mut()) };
    S_OK
}
unsafe extern "system" fn class_name(_: *mut c_void, name: *mut *mut c_void) -> i32 {
    if name.is_null() { return E_POINTER }
    // SAFETY: a place for a string; null is the empty one.
    unsafe { *name = std::ptr::null_mut() };
    S_OK
}
unsafe extern "system" fn trust(_: *mut c_void, level: *mut i32) -> i32 {
    if level.is_null() { return E_POINTER }
    // SAFETY: a place for a number.
    unsafe { *level = 0 };
    S_OK
}

/// # Safety
/// `head` is that of a [`Face`], called by an entry of its table.
unsafe fn called(head: *const Head, slot: usize, r: &Registers) -> u64 {
    // SAFETY: by the caller. The object is held for as long as it is in use: a function may end it.
    let (face, o, _held) = unsafe {
        let this = head.cast_mut().cast::<c_void>();
        let (face, o) = face(this);
        (face, o, IUnknown::from_raw_borrowed(&this).cloned())
    };
    let t = &o.tables[face.number];
    let Some(Some(m)) = t.methods.get(slot - t.first) else { return E_NOTIMPL as u32 as u64 };
    // SAFETY: the table has the function for the places of this method.
    let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe { m.run(r, |values| o.answers.answer(face.number, slot - t.first, values)) }));
    let code = match done {
        Ok(Ok(word)) => return word,
        Ok(Err(Fail::Result(code, text))) => {
            // the caller can ask for the text
            let code = if code < 0 { code } else { E_FAIL };
            HRESULT::from(windows_core::Error::new(HRESULT(code), text)).0
        }
        Ok(Err(Fail::Type(text) | Fail::Missing(text))) => {
            eprintln!("lith: {} could not be answered: {text}", m.method.label);
            E_FAIL
        }
        Err(_) => {
            eprintln!("lith: panic in a call of {}", m.method.label);
            E_FAIL
        }
    };
    if matches!(&m.method.result, Given::Direct(t) if !matches!(**t, Shape::Hresult)) { 0 } else { code as u32 as u64 }
}
/// Where a result goes.
struct Place<'m> {
    to: u64,
    shape: &'m Shape,
    count: Count,
    /// A pointer among the arguments: its value comes in a list, which is empty when the function did not set it.
    cell: bool,
}
enum Count {
    One,
    /// The caller has the room for so many.
    Room(usize),
    /// We make the array, and its number of items goes to this address.
    Made(u64),
}
impl Callable {
    /// # Safety
    /// `r` must come from a call of this method that has not returned.
    unsafe fn run(&self, r: &Registers, answer: impl FnOnce(Vec<Value>) -> super::Answer) -> Result<u64> {
        // SAFETY: by the caller.
        let all = unsafe { self.places.read(r) };
        let (m, w) = (&self.method, |at: usize| word(&all[at][..8]));
        let (mut starts, mut next) = (Vec::new(), 0);
        for a in &m.arguments {
            starts.push(next);
            next += if matches!(a.way, Way::Array { .. } | Way::Made) { 2 } else { 1 };
        }
        let (mut values, mut places) = (Vec::new(), Vec::new());
        match &m.result {
            Given::Value(shape) => places.push(Place { to: w(next), shape, count: Count::One, cell: false }),
            Given::Array(shape) => places.push(Place { to: w(next + 1), shape, count: Count::Made(w(next)), cell: false }),
            Given::Nothing | Given::Direct(_) => {}
        }
        for (a, &at) in m.arguments.iter().zip(&starts) {
            let shape = &*a.shape;
            let (from, count) = match a.way {
                // SAFETY: by the caller, it is a value of this type.
                Way::Value => { values.push(unsafe { read(shape, &all[at], false) }?); continue }
                // SAFETY: by the caller, the address leads to one.
                Way::Reference if w(at) != 0 => { values.push(unsafe { read(shape, std::slice::from_raw_parts(w(at) as *const u8, shape.size()), false) }?); continue }
                Way::Reference => { values.push(Value::Null); continue }
                Way::Out | Way::Made => {
                    let made = matches!(a.way, Way::Made);
                    places.push(Place { to: w(at + usize::from(made)), shape, count: if made { Count::Made(w(at)) } else { Count::One }, cell: true });
                    values.push(Value::List(Vec::new()));
                    continue;
                }
                Way::Array { .. } => (w(at + 1), w(at) as u32 as usize),
                Way::Items { count, .. } => (w(at), count.map_or(0, |n| word(&all[starts[n]][..m.arguments[n].shape.size()]) as usize)),
            };
            if matches!(a.way, Way::Array { fill: true } | Way::Items { fill: true, .. }) {
                places.push(Place { to: from, shape, count: Count::Room(count), cell: false });
                values.push(Value::Number(count as f64));
            } else {
                // SAFETY: by the caller, so many items are there.
                values.push(unsafe { read_items(shape, from as *const u8, if from == 0 { 0 } else { count }, false) }?);
            }
        }
        let mut given = answer(values).map_err(|(code, text)| Fail::Result(code, text))?.into_iter();
        let (mut frame, mut writes, mut register) = (Frame::default(), Vec::new(), [0; 8]);
        let what = || format!("What {} gives", m.label);
        if let Given::Direct(t) = &m.result { if t.size() > 0 { frame.write(t, &given.next().unwrap_or(Value::Null), &mut register[..t.size()], &what)?; } }
        for p in &places {
            let value = match given.next() { Some(Value::List(mut of)) if p.cell => of.pop(), v => v };
            match (&p.count, value) {
                (Count::One, v) => {
                    let mut b = vec![0; p.shape.size()];
                    if let Some(v) = v { frame.write(p.shape, &v, &mut b, &what)?; }
                    writes.push((p.to, b));
                }
                (Count::Made(count), v) => {
                    let (n, b) = v.map_or(Ok((0, Vec::new())), |v| write_items(&mut frame, p.shape, &v, &what))?;
                    writes.push((*count, (n as u32).to_le_bytes().to_vec()));
                    writes.push((p.to, frame.block(&b)?.to_le_bytes().to_vec()));
                }
                (Count::Room(room), Some(v)) => {
                    let (n, b) = write_items(&mut frame, p.shape, &v, &what)?;
                    if n > *room { return Err(Fail::Type(format!("{} has {n} items, and its caller has room for {room}", what()))) }
                    writes.push((p.to, b));
                }
                (Count::Room(_), None) => {}
            }
        }
        for (to, b) in writes {
            // SAFETY: by the caller, a place of this size for a result, or null.
            if to != 0 { unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), to as *mut u8, b.len()) } }
        }
        frame.give();
        Ok(u64::from_le_bytes(register))
    }
}

// ---- Objects of ours

fn methods(t: &Type) -> Result<(Table, Vec<String>)> {
    let Some((_, all)) = metadata::tables(t)?.into_iter().next() else { return Err(Fail::Type(format!("{t} is no interface"))) };
    let (names, made): (Vec<_>, Vec<_>) = all.into_iter().map(|(name, found): (String, Found)| (name.clone(), Method::of(&found, None, format!("{t}.{name}").into()))).unzip();
    Ok((Table::of(vec![metadata::id(t)?], 6, made.into_iter().map(|m| m.map(Some)).collect::<Result<_>>()?)?, names))
}
struct Named<F> { names: Vec<Vec<String>>, answer: F }
impl<F: Fn(&str, &[Value]) -> super::Answer + Send + Sync> Answers for Named<F> {
    fn answer(&self, table: usize, method: usize, values: Vec<Value>) -> super::Answer { (self.answer)(&self.names[table][method], &values) }
}
/// An object with these interfaces, whose methods are known by their names.
fn named(interfaces: &[Type], answer: impl Fn(&str, &[Value]) -> super::Answer + Send + Sync + 'static) -> Result<Reference> {
    let (tables, names): (Vec<_>, Vec<_>) = interfaces.iter().map(methods).collect::<Result<Vec<_>>>()?.into_iter().unzip();
    object(tables.into(), Box::new(Named { names, answer }))
}
fn none(code: i32) -> super::Answer { Err((code, String::new())) }

/// A delegate that calls `run`.
pub(super) fn delegate(t: &Type, run: impl Fn(Vec<Value>) -> super::Answer + Send + Sync + 'static) -> Result<Reference> {
    struct One<F>(F);
    impl<F: Fn(Vec<Value>) -> super::Answer + Send + Sync> Answers for One<F> {
        fn answer(&self, _: usize, _: usize, values: Vec<Value>) -> super::Answer { (self.0)(values) }
    }
    let found = metadata::exactly_delegate(t)?;
    let table = Table::of(vec![found.id], 3, vec![Some(Method::of(&found, None, t.to_string().into())?)])?;
    object([table].into(), Box::new(One(run)))
}
pub(super) fn reference(t: &Type, value: Value) -> Result<Reference> {
    named(std::slice::from_ref(t), move |name, _| if name == "get_Value" { Ok(vec![value.clone()]) } else { none(E_NOTIMPL) })
}
pub(super) fn pair(t: &Type, of: Vec<Value>) -> Result<Reference> {
    named(std::slice::from_ref(t), move |name, _| of.get(usize::from(name == "get_Value")).map_or_else(|| none(E_FAIL), |v| Ok(vec![v.clone()])))
}
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Boolean(a), Value::Boolean(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Long(a), Value::Long(b)) => a == b,
        (Value::Text(a), Value::Text(b)) => a == b,
        (Value::Object(a), Value::Object(b)) => a.is_same(b).unwrap_or(false),
        (Value::List(a), Value::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        _ => false,
    }
}
/// What `GetMany` gives: so many of the items from `start` as there is room for.
fn many(items: &[Value], start: usize, room: Option<&Value>) -> super::Answer {
    let room = if let Some(Value::Number(n)) = room { *n as usize } else { 0 };
    let part: Vec<_> = items.iter().skip(start).take(room).cloned().collect();
    let count = Value::Number(part.len() as f64);
    Ok(vec![count, Value::List(part)])
}
/// What an array or a map of the program is for Windows: a copy that does not change. The items of a map are pairs.
pub(super) fn collection(t: &Type, items: Vec<Value>) -> Result<Reference> {
    let Type::Generic(name, of) = t else { return Err(Fail::Type(format!("{t} is no collection"))) };
    let map = matches!(name.strip_prefix(COLLECTIONS), Some("IMap" | "IMapView"));
    let element = if map { Arc::new(generic(COLLECTIONS, "IKeyValuePair", of)) } else { of[0].clone() };
    let of_element = |name: &str| generic(COLLECTIONS, name, std::slice::from_ref(&element));
    let (iterable, iterator) = (of_element("IIterable"), of_element("IIterator"));
    let view = if map { generic(COLLECTIONS, "IMapView", of) } else { of_element("IVectorView") };
    let whole = if map { generic(COLLECTIONS, "IMap", of) } else { of_element("IVector") };
    let items: Arc<[Value]> = items.into();
    let own = view.clone();
    let wrong = |e: Fail| match e { Fail::Result(code, text) => (code, text), Fail::Type(text) | Fail::Missing(text) => (E_FAIL, text) };
    named(&[iterable, view, whole], move |name, values| {
        let index = || if let Some(Value::Number(n)) = values.first() { *n as usize } else { usize::MAX };
        let keyed = || items.iter().find_map(|i| match i { Value::List(pair) if same(&pair[0], &values[0]) => Some(pair[1].clone()), _ => None });
        match name {
            "First" => iterate(&iterator, items.clone()).map(|i| vec![Value::Object(i)]).map_err(wrong),
            "get_Size" => Ok(vec![Value::Number(items.len() as f64)]),
            "GetAt" => items.get(index()).map_or_else(|| none(E_BOUNDS), |v| Ok(vec![v.clone()])),
            "GetView" => collection(&own, items.to_vec()).map(|v| vec![Value::Object(v)]).map_err(wrong),
            "GetMany" => many(&items, index(), values.get(1)),
            "IndexOf" => {
                let at = items.iter().position(|i| same(i, &values[0]));
                Ok(vec![Value::Boolean(at.is_some()), Value::List(vec![Value::Number(at.unwrap_or(0) as f64)])])
            }
            "HasKey" => Ok(vec![Value::Boolean(keyed().is_some())]),
            "Lookup" => keyed().map_or_else(|| none(E_BOUNDS), |v| Ok(vec![v])),
            _ => none(E_NOTIMPL),
        }
    })
}
fn iterate(t: &Type, items: Arc<[Value]>) -> Result<Reference> {
    let at = AtomicUsize::new(0);
    named(std::slice::from_ref(t), move |name, values| {
        // an iterator belongs to one caller at a time
        let now = at.load(Ordering::Acquire);
        match name {
            "get_Current" => items.get(now).map_or_else(|| none(E_BOUNDS), |v| Ok(vec![v.clone()])),
            "get_HasCurrent" => Ok(vec![Value::Boolean(now < items.len())]),
            "MoveNext" => {
                at.store((now + 1).min(items.len()), Ordering::Release);
                Ok(vec![Value::Boolean(now + 1 < items.len())])
            }
            "GetMany" => {
                let given = many(&items, now, values.first())?;
                if let Some(Value::Number(n)) = given.first() { at.store(now + *n as usize, Ordering::Release) }
                Ok(given)
            }
            _ => none(E_NOTIMPL),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Nothing;
    impl Answers for Nothing {
        fn answer(&self, _: usize, _: usize, _: Vec<Value>) -> crate::com::Answer { unreachable!("no method has a function") }
    }

    /// The caller of an interface of classic COM knows methods that the program did not write down.
    #[test]
    fn a_method_that_the_program_left_out_is_not_implemented() {
        let object = object(vec![Table::of(vec![Guid::from_u128(7)], 3, vec![None]).unwrap()].into(), Box::new(Nothing)).unwrap();
        for slot in [3, 4, LONGEST - 1] {
            // SAFETY: the table has this many entries, and that function takes anything.
            let said = unsafe { super::super::runtime::entry(&object.query(&IID_IUNKNOWN).unwrap().unwrap(), slot, &[]) };
            assert!(matches!(said, Err(Fail::Result(E_NOTIMPL, _))), "{slot}: {said:?}");
        }
    }
}
