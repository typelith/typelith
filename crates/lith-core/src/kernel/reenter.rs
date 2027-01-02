//! Foreign code that a native entry calls may come back to the thread of the program before it returns. This is how it reaches the
//! program then: the entry lends its scope for the time of the call.
use super::*;

struct Lent {
    scope: *mut Scope<'static>,
    function: *const Managed<'static, Any>,
}
thread_local! {
    static LENT: Cell<Option<NonNull<Lent>>> = const { Cell::new(None) };
}
/// Puts back what was lent before, also when the call unwinds.
struct Restore(Option<NonNull<Lent>>);
impl Drop for Restore {
    fn drop(&mut self) {
        LENT.set(self.0);
    }
}

/// Runs `foreign`. Until it returns, [`reenter`] on this thread calls `function`.
pub fn lend<R>(scope: &mut Scope<'_>, function: &Managed<'_, Any>, foreign: impl FnOnce() -> R) -> R {
    let lent = Lent { scope: std::ptr::from_mut(scope).cast(), function: std::ptr::from_ref(function).cast() };
    let _restore = Restore(LENT.replace(Some(NonNull::from(&lent))));
    foreign()
}
/// Calls the function that was lent to this thread. None when there is none, which is also so during such a call.
pub fn reenter(args: &[Immediate]) -> Option<Result<()>> {
    let lent = LENT.take()?;
    let _restore = Restore(Some(lent));
    // SAFETY: `lend` is below on the stack of this very thread and uses neither before `foreign` returns. It was taken out, so nobody
    // else has the scope until `_restore`.
    let (scope, function) = unsafe { (&mut *lent.as_ref().scope, &*lent.as_ref().function) };
    let args: Vec<_> = args.iter().map(|a| scope.immediate(*a)).collect();
    Some(scope.invoke_value(function, &args).map(drop))
}
