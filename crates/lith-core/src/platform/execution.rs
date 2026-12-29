//! The host scopes a synchronous isolate run on its owner thread, including teardown.
use std::cell::Cell;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionKind {
    Main,
    Worker,
    HeadlessTask,
}

thread_local! {
    static CURRENT: Cell<ExecutionKind> = const { Cell::new(ExecutionKind::Main) };
}

impl ExecutionKind {
    pub fn current() -> Self { CURRENT.get() }

    /// Run the whole event loop here, never just the construction of a future.
    pub fn run<T>(self, entry: impl FnOnce() -> T) -> T {
        struct Restore(ExecutionKind);
        impl Drop for Restore {
            fn drop(&mut self) { CURRENT.set(self.0); }
        }
        let _restore = Restore(CURRENT.replace(self));
        entry()
    }
}

#[test]
fn headless_is_scoped_to_the_owner_even_on_unwind() {
    use ExecutionKind::*;
    HeadlessTask.run(|| {
        assert_eq!(ExecutionKind::current(), HeadlessTask);
        assert_eq!(std::thread::spawn(ExecutionKind::current).join().unwrap(), Main);
        assert!(std::panic::catch_unwind(|| Worker.run(|| panic!("entry"))).is_err());
        assert_eq!(ExecutionKind::current(), HeadlessTask);
    });
    assert_eq!(ExecutionKind::current(), Main);
}
