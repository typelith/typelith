//! Where the callbacks of an isolate / program thread go: each isolate (or thread in standalone bridge tests) that listens
//! has its own sink, and a call carries its caller's, so what it registers reports there whichever thread runs it.
//! Callback ids are the listening isolate's own numbers: two isolates may use the same ones without colliding.
#[cfg(any(feature = "rt", windows, test, feature = "ffi"))]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(any(feature = "rt", windows, test, feature = "ffi"))]
use std::sync::{Arc, Weak};
#[cfg(any(windows, test, feature = "ffi"))]
use std::thread::{current, ThreadId};
#[cfg(any(feature = "rt", windows, test, feature = "ffi"))]
use parking_lot::Mutex;

/// Where callbacks go (the export layer forwards them to the Port of the isolate that listens).
pub trait Sink: Send + Sync {
    /// The platform called callback `id`: `args` is the Bincode-LE of its parameters.
    fn callback(&self, id: u64, args: Vec<u8>);
    /// The platform let go of callback `id`: the program may drop it. Zero: another listener of the isolate took over, and
    /// every id is dead.
    fn dropped(&self, id: u64);
}

/// The sink of the isolate that issued a call. None, or no longer alive: nobody hears of its callbacks.
#[cfg(any(windows, test, feature = "ffi"))]
pub(crate) type Source = Option<Weak<dyn Sink>>;

#[cfg(any(windows, test, feature = "ffi"))]
type Owner = (ThreadId, u64);

#[cfg(any(feature = "rt", windows, test, feature = "ffi"))]
static ISOLATE_ID_READER: AtomicUsize = AtomicUsize::new(0);

#[cfg(any(windows, test, feature = "ffi"))]
fn current_owner() -> Owner {
    let reader = ISOLATE_ID_READER.load(Ordering::Acquire);
    let isolate_id = if reader == 0 {
        0
    } else {
        // SAFETY: installed once by `bind_isolate_sink` with `runtime_current_isolate_id`.
        unsafe { std::mem::transmute::<usize, fn() -> u64>(reader)() }
    };
    (current().id(), isolate_id)
}

#[cfg(feature = "rt")]
mod isolate_binding {
    use super::*;
    use crate::kernel::Scope;

    type ClearFn = fn(&Arc<dyn Sink>);
    static TEARDOWN_SINKS: Mutex<Vec<(u64, Weak<dyn Sink>, ClearFn)>> = Mutex::new(Vec::new());

    #[cfg(not(test))]
    extern "C" {
        fn lith_isolate_id(iso: *mut lith_abi::Isolate) -> u64;
    }

    #[cfg(not(test))]
    fn runtime_current_isolate_id() -> u64 {
        unsafe { lith_isolate_id(lith_abi::lithrt_isolate_current()) }
    }

    #[cfg(not(test))]
    unsafe extern "C" fn teardown_isolate_sinks(isolate_id: u64) {
        let mut drained = Vec::new();
        TEARDOWN_SINKS.lock().retain(|(id, weak, clear)| {
            if *id == isolate_id {
                if let Some(sink) = weak.upgrade() {
                    drained.push((sink, *clear));
                }
                false
            } else {
                weak.strong_count() > 0
            }
        });
        for (sink, clear) in drained {
            clear(&sink);
        }
    }

    pub fn bind(scope: &Scope<'_>, sink: &Arc<dyn Sink>, clear: ClearFn) {
        #[cfg(not(test))]
        {
            ISOLATE_ID_READER.store(runtime_current_isolate_id as fn() -> u64 as usize, Ordering::Release);
            let iso = scope.raw_isolate();
            let isolate_id = unsafe { lith_isolate_id(iso) };
            if isolate_id != 0 {
                TEARDOWN_SINKS.lock().push((isolate_id, Arc::downgrade(sink), clear));
                unsafe { lith_abi::lithrt_isolate_on_teardown(iso, teardown_isolate_sinks) };
            }
        }
        #[cfg(test)]
        let _ = (scope, sink, clear, &TEARDOWN_SINKS);
    }
}

#[cfg(feature = "rt")]
#[doc(hidden)]
pub fn bind_isolate_sink(scope: &crate::kernel::Scope<'_>, sink: &Arc<dyn Sink>, clear: fn(&Arc<dyn Sink>)) {
    isolate_binding::bind(scope, sink, clear);
}

#[cfg(test)]
pub(crate) fn with_test_isolate_id<T>(id: u64, f: impl FnOnce() -> T) -> T {
    thread_local! {
        static TEST_ID: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    }
    fn read_test_id() -> u64 {
        TEST_ID.with(std::cell::Cell::get)
    }
    let prev_reader = ISOLATE_ID_READER.swap(read_test_id as fn() -> u64 as usize, Ordering::AcqRel);
    let prev_id = TEST_ID.with(|c| c.replace(id));
    let out = f();
    TEST_ID.with(|c| c.set(prev_id));
    ISOLATE_ID_READER.store(prev_reader, Ordering::Release);
    out
}

/// The isolates / threads that listen, each with one sink.
#[cfg(any(windows, test, feature = "ffi"))]
#[derive(Default)]
pub(crate) struct Sources(Mutex<Vec<(Owner, Arc<dyn Sink>)>>);
#[cfg(any(windows, test, feature = "ffi"))]
impl Sources {
    /// `sink` listens for the calling isolate / thread from here on. True when it replaced another listener, which is told.
    pub(crate) fn open(&self, sink: Arc<dyn Sink>) -> bool {
        let caller = current_owner();
        let old = {
            let mut sources = self.0.lock();
            match sources.iter_mut().find(|(c, _)| *c == caller) {
                Some((_, s)) if Arc::ptr_eq(s, &sink) => return false,
                Some((_, s)) => std::mem::replace(s, sink),
                None => {
                    sources.push((caller, sink));
                    return false;
                }
            }
        };
        old.dropped(0); // outside the lock: this may close the old listener
        true
    }
    /// `sink` listens no more (again: no effect). From any thread.
    pub(crate) fn close(&self, sink: &Arc<dyn Sink>) {
        self.0.lock().retain(|(_, s)| !Arc::ptr_eq(s, sink));
    }
    /// The sink of the calling isolate / thread.
    pub(crate) fn current(&self) -> Source {
        let caller = current_owner();
        self.0.lock().iter().find(|(c, _)| *c == caller).map(|(_, s)| Arc::downgrade(s))
    }
    /// The sink behind `source` while it listens.
    pub(crate) fn listening(&self, source: &Source) -> Option<Arc<dyn Sink>> {
        let sink = source.as_ref()?.upgrade()?;
        self.0.lock().iter().any(|(_, s)| Arc::ptr_eq(s, &sink)).then_some(sink)
    }
}

/// The `lith` class that forwards a bridge's callbacks to a Port while it is open (an open Port keeps the program alive),
/// and the record it posts. One definition for every `lith bindgen` export crate; `$set` / `$clear` are the bridge's.
#[macro_export]
macro_rules! port_listener {
    ($record:ident, $listener:ident, $set:path, $clear:path) => {
        /// One callback (`dropped`: the platform released it, `args` is empty).
        #[lith::record]
        pub struct $record {
            id: f64,
            args: lith::OwnedBytes,
            dropped: bool,
        }

        struct ToPort(parking_lot::Mutex<lith::Port<$record>>);
        impl $crate::event_source::Sink for ToPort {
            fn callback(&self, id: u64, args: Vec<u8>) {
                self.0.lock().post($record { id: id as f64, args: lith::OwnedBytes::from_vec(args), dropped: false });
            }
            fn dropped(&self, id: u64) {
                self.0.lock().post($record { id: id as f64, args: lith::OwnedBytes::from_vec(Vec::new()), dropped: true });
            }
        }

        /// Forwards callbacks to a Port while open.
        #[lith::class]
        #[repr(C)]
        pub struct $listener {
            port: Option<(lith::Port<$record>, std::sync::Arc<dyn $crate::event_source::Sink>)>,
        }

        /// A Worker that ends does not close its listener.
        impl Drop for $listener {
            fn drop(&mut self) {
                if let Some((_, sink)) = self.port.take() {
                    $clear(&sink);
                }
            }
        }

        #[lith::methods]
        impl $listener {
            #[lith(record_port)]
            pub fn open(scope: &mut lith::Scope<'_>, events: lith::Port<$record>) -> lith::Result<lith::Pinned<$listener>> {
                let sink: std::sync::Arc<dyn $crate::event_source::Sink> = std::sync::Arc::new(ToPort(parking_lot::Mutex::new(events.clone())));
                let listener = $listener { port: Some((events, sink.clone())) }.into_managed(scope)?.pin()?;
                $crate::event_source::bind_isolate_sink(scope, &sink, $clear);
                $set(sink);
                Ok(listener)
            }

            /// Stops forwarding (again: no effect).
            #[lith(receiver)]
            pub fn close(listener: lith::Pinned<$listener>, scope: &mut lith::Scope<'_>) -> lith::Result<()> {
                let port = listener.get(scope)?.with_mut(scope, |l| l.port.take())?;
                if let Some((port, sink)) = port {
                    $clear(&sink);
                    port.close(scope)?;
                }
                Ok(())
            }
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct TestSink(Mutex<Vec<u64>>);
    impl Sink for TestSink {
        fn callback(&self, id: u64, _args: Vec<u8>) {
            self.0.lock().push(id);
        }
        fn dropped(&self, id: u64) {
            self.0.lock().push(id + 1000);
        }
    }

    #[test]
    fn distinct_isolate_ids_on_one_thread_keep_independent_sinks() {
        let sources = Sources::default();
        let s1: Arc<dyn Sink> = Arc::new(TestSink::default());
        let s2: Arc<dyn Sink> = Arc::new(TestSink::default());
        assert!(!with_test_isolate_id(10, || sources.open(s1.clone())));
        assert!(!with_test_isolate_id(20, || sources.open(s2.clone())));
        let src1 = with_test_isolate_id(10, || sources.current());
        let src2 = with_test_isolate_id(20, || sources.current());
        assert!(Arc::ptr_eq(&sources.listening(&src1).unwrap(), &s1));
        assert!(Arc::ptr_eq(&sources.listening(&src2).unwrap(), &s2));
        sources.close(&s1);
        assert!(sources.listening(&src1).is_none());
        assert!(Arc::ptr_eq(&sources.listening(&src2).unwrap(), &s2));
    }
}
