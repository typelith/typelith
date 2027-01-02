//! The running functions of this thread. Each has a record in its own stack frame (`InspectFrame`), which compiled code links at the
//! entry and unlinks in front of every return. What the debugger remembers of one is a `Detail` here, made when it is first asked for:
//! a function that nobody looks at costs its record and no call.
use super::*;
use debugger::Function;
use lith_abi::{InspectFrame, InspectFunction, InspectThread, StringHeader, INSPECT_COROUTINE, INSPECT_RAISED, INSPECT_STATEMENTS};
#[cfg(any(test, feature = "lapis"))]
use lith_abi::INSPECT_TSX;
use std::ptr::{self, NonNull};

pub(super) const GATE_OFF: u8 = 0;

pub(super) struct Shared(InspectThread);
// SAFETY: another thread touches only `gate`, which is atomic. `top` is of the thread that made it.
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}
impl Shared {
    pub(super) fn arm(&self) {
        self.0.gate.store(INSPECT_STATEMENTS, Ordering::Release);
    }
}
thread_local! {
    // Compiled code keeps the address while it runs, even when the session ends below it.
    static THREAD: Arc<Shared> = Arc::new(Shared(InspectThread { gate: AtomicU8::new(GATE_OFF), top: ptr::null_mut() }));
    /// Asked once: for the main thread of Linux it takes reading a file.
    static STACK_END: usize = crate::platform::stack::current_bounds().map_or(usize::MAX, |b| b.upper);
    static DETAILS: RefCell<Details> = const { RefCell::new(Details { list: Vec::new(), made: 0 }) };
    static FUNCTIONS: RefCell<Functions> = RefCell::default();
}
pub(super) fn thread() -> Arc<Shared> {
    THREAD.with(Arc::clone)
}
pub(super) fn gate() -> u8 {
    THREAD.with(|t| t.0.gate.load(Ordering::Acquire))
}
pub(super) fn set_gate(value: u8) {
    THREAD.with(|t| t.0.gate.swap(value, Ordering::AcqRel));
}
#[no_mangle]
pub extern "C" fn lith_inspect_thread() -> *const InspectThread {
    THREAD.with(|t| &raw const t.0)
}

pub(super) type Link = NonNull<InspectFrame>;
/// The records, innermost first. Each has to lie in the used part of the stack, above the one before it. One that does not is of a
/// function that returned without unlinking it: an error of the compiler, which ends the process here and not at some later read.
pub(super) struct Links {
    at: *mut InspectFrame,
    below: usize,
    end: usize,
}
#[inline(never)]
pub(super) fn links() -> Links {
    let here = 0u8;
    // SAFETY: only this thread writes `top`.
    let at = THREAD.with(|t| unsafe { (&raw const t.0.top).read() });
    Links { at, below: ptr::from_ref(&here) as usize, end: STACK_END.with(|end| *end) }
}
impl Iterator for Links {
    type Item = Link;
    fn next(&mut self) -> Option<Link> {
        let at = NonNull::new(self.at)?;
        let address = at.as_ptr() as usize;
        assert!(address > self.below && address < self.end && at.is_aligned(), "internal error: the record of a function that returned");
        self.below = address;
        // SAFETY: a linked record is in the frame of a function that has not returned.
        self.at = unsafe { at.as_ref() }.previous;
        Some(at)
    }
}

/// A frame as the record has it.
#[derive(Clone, Copy)]
pub(super) struct Place {
    function: *const InspectFunction,
    /// 1 + the statement, or 0 before the first one.
    site: u32,
}
impl Place {
    /// # Safety
    /// `at` is linked.
    pub(super) unsafe fn of(at: Link) -> Self {
        let frame = at.as_ref();
        Self { function: frame.function, site: frame.site & !INSPECT_RAISED }
    }
    pub(super) fn site(self) -> Option<u32> {
        self.site.checked_sub(1)
    }
    pub(super) fn body(self) -> Arc<Body> {
        body(self.function)
    }
    pub(super) fn frame(self) -> Frame {
        let f = self.body();
        // Before its first statement a function is where that one is.
        let (line, column) = self.site().and_then(|site| f.function.sites.get(&site)).map_or((f.line, f.column), |d| (d.line, d.column));
        Frame { image: f.image, def: f.def, site: self.site().unwrap_or(u32::MAX), line, column, name: f.name.clone(), url: f.url.clone() }
    }
}
/// The call stack, outermost first.
pub(super) fn stack() -> Vec<Frame> {
    // SAFETY: links() yields linked records.
    let mut frames: Vec<_> = links().map(|at| unsafe { Place::of(at) }.frame()).collect();
    frames.reverse();
    frames
}
#[cfg(any(test, feature = "lapis"))]
/// The innermost frame of a `.tsx` module: where the program makes an element.
pub(super) fn element_place() -> Option<Frame> {
    // SAFETY: links() yields linked records, whose functions are static or of an image that stays.
    links().find(|at| unsafe { (*at.as_ref().function).flags & INSPECT_TSX != 0 }).map(|at| unsafe { Place::of(at) }.frame())
}

/// # Safety
/// `at` is linked.
pub(super) unsafe fn is_coroutine(at: Link) -> bool {
    (*at.as_ref().function).flags & INSPECT_COROUTINE != 0
}

/// The first statement of an exception's way out: whether nobody was told of it. Tells the caller of an escaping one.
pub(super) fn raised(escaping: bool) -> bool {
    let Some(at) = links().next() else { return false };
    // SAFETY: both records are linked, and only this thread reads or writes them.
    unsafe {
        let site = &raw mut (*at.as_ptr()).site;
        let seen = *site & INSPECT_RAISED != 0;
        *site &= !INSPECT_RAISED;
        if escaping {
            if let Some(caller) = NonNull::new(at.as_ref().previous) { (*caller.as_ptr()).site |= INSPECT_RAISED; }
        }
        !seen
    }
}

/// A compiled body, decoded when somebody looks at it.
pub(super) struct Body {
    pub(super) url: String,
    name: String,
    pub(super) image: u64,
    def: u32,
    line: u32,
    column: u32,
    pub(super) function: Arc<Function>,
}
#[derive(Default)]
struct Functions {
    /// By module, image and number. The driver tells those of the program's own modules beforehand.
    known: HashMap<(String, u64, u32), Arc<Function>>,
    bodies: FastMap<usize, Arc<Body>>,
}
fn body(at: *const InspectFunction) -> Arc<Body> {
    // SAFETY: it is static, or of an image that stays; its texts are string literals.
    let f = unsafe { &*at };
    FUNCTIONS.with_borrow_mut(|all| {
        // A patch may take the memory of one that was refused.
        if let Some(body) = all.bodies.get(&(at as usize)).filter(|b| (b.image, b.def) == (f.image.into(), f.def)) { return body.clone(); }
        STR_DECODE_COUNT.fetch_add(3, Ordering::Relaxed);
        let body = Arc::new({
            // SAFETY: a string literal, see above.
            let text = |p: *const StringHeader| unsafe { heap::string(Value(p as _)) }.unwrap_or_default();
            let (url, image) = (text(f.module), u64::from(f.image));
            let function = all.known.entry((url.clone(), image, f.def)).or_insert_with(|| Arc::new(Function::decode(&text(f.rows)))).clone();
            Body { url, name: text(f.name), image, def: f.def, line: f.line, column: f.column, function }
        });
        all.bodies.insert(at as usize, body.clone());
        body
    })
}
pub(super) fn know(url: &str, image: u64, def: u32, rows: &str) {
    FUNCTIONS.with_borrow_mut(|f| { f.known.entry((url.into(), image, def)).or_insert_with(|| Arc::new(Function::decode(rows))); });
}
/// The functions of a module.
pub(super) fn functions_of(url: &str, image: u64) -> Vec<Arc<Function>> {
    FUNCTIONS.with_borrow(|f| f.known.iter().filter(|((u, i, _), _)| *i == image && u == url).map(|(_, f)| f.clone()).collect())
}
pub(super) fn known() -> usize {
    FUNCTIONS.with_borrow(|f| f.known.len())
}
/// The image was never used.
pub(super) fn discard(image: u64) {
    FUNCTIONS.with_borrow_mut(|f| {
        f.known.retain(|(_, i, _), _| *i != image);
        f.bodies.retain(|_, b| b.image != image);
    });
}

/// What the debugger remembers of a running function.
#[derive(Default)]
pub(super) struct Detail {
    /// Set by `remember`, like `number`.
    pub(super) at: Option<Link>,
    /// Stands in the record too: another call at the same address has another number, or none.
    pub(super) number: u32,
    pub(super) function: Arc<Function>,
    /// The statement that `roots` are of.
    pub(super) site: u32,
    pub(super) roots: Vec<Value>,
    pub(super) polling: bool,
    pub(super) token: debugger::Token,
    /// The number of its coroutine.
    pub(super) identity: Option<u64>,
    pub(super) parents: Vec<debugger::History>,
}
struct Details {
    /// Outermost first.
    list: Vec<Detail>,
    made: u32,
}
impl Details {
    /// Drops those of functions that returned. They are the last ones: a function returns after all that it called.
    fn settle(&mut self) {
        let mut links = links();
        let mut at = links.next();
        while let Some(last) = self.list.last() {
            let kept = last.at.expect("a remembered frame has a record");
            while at.is_some_and(|a| a < kept) { at = links.next(); }
            // SAFETY: the record is linked when it is the one of the list.
            if at == Some(kept) && unsafe { kept.as_ref() }.detail == last.number { break; }
            self.list.pop();
        }
    }
    fn index(&self, at: Link) -> Result<usize, usize> {
        let index = self.list.partition_point(|d| d.at > Some(at));
        if self.list.get(index).is_some_and(|d| d.at == Some(at)) { Ok(index) } else { Err(index) }
    }
}
/// The details of the running functions, outermost first; some may have none.
pub(super) fn details<T>(read: impl FnOnce(&mut Vec<Detail>) -> T) -> T {
    DETAILS.with_borrow_mut(|d| {
        d.settle();
        read(&mut d.list)
    })
}
pub(super) fn detail<T>(at: Link, read: impl FnOnce(&mut Detail) -> T) -> Option<T> {
    DETAILS.with_borrow_mut(|d| {
        d.settle();
        d.index(at).ok().map(|index| read(&mut d.list[index]))
    })
}
/// Makes the detail of a linked record that has none.
pub(super) fn remember(at: Link, make: impl FnOnce(Arc<Function>, Option<Value>) -> Detail) {
    if detail(at, |_| ()).is_some() { return; }
    // SAFETY: the record is linked, and its function is static or of an image that stays.
    let (place, coroutine) = unsafe { (Place::of(at), is_coroutine(at).then_some(at.as_ref().coroutine)) };
    let made = make(place.body().function.clone(), coroutine);
    DETAILS.with_borrow_mut(|d| {
        d.made = d.made.checked_add(1).unwrap_or(1);
        let index = d.index(at).unwrap_err();
        // SAFETY: linked, and only this thread reads or writes it.
        unsafe { (*at.as_ptr()).detail = d.made; }
        d.list.insert(index, Detail { at: Some(at), number: d.made, ..made });
    });
}
/// Takes the detail of the innermost function, which stops running without an end.
pub(super) fn take(at: Link) -> Option<Detail> {
    DETAILS.with_borrow_mut(|d| {
        d.settle();
        d.index(at).ok().map(|index| d.list.remove(index))
    })
}
/// The values that the debugger shows of the functions that are running. A collection comes at any time, so not while they are written.
pub(super) fn roots() -> Vec<Value> {
    DETAILS.with(|d| {
        if let Ok(mut d) = d.try_borrow_mut() { d.settle(); }
        d.borrow().list.iter().flat_map(|d| d.roots.iter().copied()).collect()
    })
}
/// The session is over.
pub(super) fn forget() {
    set_gate(GATE_OFF);
    DETAILS.with_borrow_mut(|d| d.list.clear());
    FUNCTIONS.set(Functions::default());
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::sync::OnceLock;

    pub(in super::super) fn test_function(flags: u32) -> *const InspectFunction {
        static TEXT: OnceLock<usize> = OnceLock::new();
        let empty = *TEXT.get_or_init(|| Box::leak(Box::new([0u64; 4])).as_mut_ptr() as usize) as *const StringHeader;
        // SAFETY: a static empty string.
        unsafe { (*empty.cast_mut()).header = lith_abi::ObjectHeader { ref_count: lith_abi::IMMORTAL_COUNT, type_and_flags: lith_abi::TYPE_ASCII_STRING.0 | lith_abi::HF_STATIC }; }
        Box::leak(Box::new(InspectFunction { rows: empty, module: empty, name: empty, image: 0, def: 0, line: 0, column: 0, flags }))
    }
    /// Runs `body` in a call of `function`, as compiled code does.
    #[inline(never)]
    pub(in super::super) fn call<T>(function: *const InspectFunction, coroutine: Value, body: impl FnOnce(Link) -> T) -> T {
        let top = THREAD.with(|t| (&raw const t.0.top).cast_mut());
        // SAFETY: the record is unlinked before it goes, and `body` does not panic across it in a test that goes on.
        unsafe {
            let mut frame = InspectFrame { previous: *top, function, coroutine, detail: 0, site: 0 };
            let at = NonNull::from(&mut frame);
            *top = at.as_ptr();
            let result = body(at);
            *top = (*at.as_ptr()).previous;
            result
        }
    }
    fn look(at: Link) {
        remember(at, |function, _| Detail { function, ..Default::default() });
    }
    fn kept() -> usize { details(|d| d.len()) }

    #[test]
    fn a_detail_goes_with_its_call_and_not_with_its_address() {
        let f = test_function(0);
        let none = Value(0);
        call(f, none, |outer| {
            let mut places = Vec::new();
            for _ in 0..3 {
                call(f, none, |inner| {
                    places.push(inner);
                    assert!(detail(inner, |_| ()).is_none(), "of the call before at this address");
                    look(inner);
                    assert_eq!(kept(), 1);
                    call(f, none, |deep| { look(deep); assert_eq!(kept(), 2); });
                    assert_eq!(kept(), 1);
                });
            }
            assert_eq!(places[0], places[2], "the address is used again");
            // The caller is remembered after what it called, and stands in front of it.
            call(f, none, |inner| {
                look(inner);
                look(outer);
                details(|d| assert_eq!(d.iter().map(|d| d.at).collect::<Vec<_>>(), [Some(outer), Some(inner)]));
                look(outer);
                assert_eq!(kept(), 2);
            });
            assert_eq!(kept(), 1);
        });
        assert_eq!((kept(), links().count()), (0, 0));
    }

    #[test]
    fn an_exception_is_told_once_on_its_way_out() {
        let f = test_function(0);
        call(f, Value(0), |outer| {
            call(f, Value(0), |_| {
                call(f, Value(0), |_| assert!(raised(true), "where it begins"));
                assert!(!raised(true), "it only passes");
            });
            assert!(!raised(false), "it is caught here");
            assert!(raised(false), "another one");
            // SAFETY: linked.
            assert_eq!(unsafe { outer.as_ref() }.site, 0);
        });
    }

    #[test]
    fn a_statement_is_where_the_record_says() {
        let f = test_function(INSPECT_TSX);
        call(f, Value(0), |at| {
            assert_eq!(stack()[0].site, u32::MAX);
            // SAFETY: linked.
            unsafe { (*at.as_ptr()).site = 8 | INSPECT_RAISED; }
            assert_eq!(stack()[0].site, 7);
            call(test_function(0), Value(0), |_| {
                assert_eq!((stack().len(), element_place().unwrap().site), (2, 7));
            });
        });
        assert!(element_place().is_none());
    }

    #[test]
    #[should_panic(expected = "the record of a function that returned")]
    fn a_record_that_was_not_unlinked_is_found() {
        let top = THREAD.with(|t| (&raw const t.0.top).cast_mut());
        #[inline(never)]
        fn leave(top: *mut *mut InspectFrame, function: *const InspectFunction) {
            let mut frame = [const { InspectFrame { previous: ptr::null_mut(), function: ptr::null(), coroutine: Value(0), detail: 0, site: 0 } }; 64];
            frame[0].function = function;
            // SAFETY: the fault under test; nothing reads the record afterwards.
            unsafe { *top = std::hint::black_box(&raw mut frame[0]); }
        }
        leave(top, test_function(0));
        links().next();
    }
}
