//! Library entry: returns an exit code, never terminates the host process.
#![forbid(unsafe_code)]
use crate::{
    isolate::{scheduling::Session, Reference},
    scheduler::run::{self, Host},
};
use std::{sync::Arc, vec::Vec};
use lith_abi::STATUS_OK;
pub fn main(args: Vec<Vec<u8>>, on_ready: impl FnOnce(Arc<Reference>)) -> i32 {
    run_main(args, false, on_ready)
}

pub(crate) fn run_main(args: Vec<Vec<u8>>, owns_process: bool, on_ready: impl FnOnce(Arc<Reference>)) -> i32 {
    run_entry(0, args, owns_process, on_ready)
}

pub(crate) fn run_entry(entry: u32, args: Vec<Vec<u8>>, owns_process: bool, on_ready: impl FnOnce(Arc<Reference>)) -> i32 {
    // The monotonic clock's epoch is its first read: read it here so monotonic times count from program start (`performance.now()` has its own origin, its first call).
    let _ = crate::platform::time::monotonic();
    match Session::new(entry, args) {
        Ok(mut session) => {
            #[cfg(test)]
            let _live_test_guard = crate::hot::enter_live_test();
            session.set_process_owner(owns_process);
            on_ready(session.reference());
            crate::scheduler::observe(crate::scheduler::Event::Main(session.reference()));
            execute_live(&mut session, crate::scheduler::Execution::enter())
        }
        // The entropy source or memory failed: say so, there is no program yet to throw in.
        Err(status) => {
            let _ = std::io::Write::write_fmt(&mut std::io::stderr(), format_args!("lith: the program could not start (status {})\n", status.0));
            1
        }
    }
}
pub fn execute(session: &mut Session) -> i32 {
    #[cfg(test)]
    let _live_test_guard = crate::hot::enter_live_test();
    execute_live(session, crate::scheduler::Execution::enter())
}
/// `execute` for a caller that counted the isolate live before it could run (a starting Worker, worker.rs).
pub(crate) fn execute_live(session: &mut Session, _live: crate::scheduler::Execution) -> i32 {
    let code = execute_inner(session);
    session
        .reference()
        .exit_code
        .store(code, core::sync::atomic::Ordering::Release);
    code
}
fn execute_inner(session: &mut Session) -> i32 {
    if let Some(code) = session.exit_code() {
        return code;
    }
    #[cfg(feature = "inspect")]
    let inspector = match session.debug_ready() {
        Ok(connection) => connection,
        Err(error) => {
            eprintln!("inspector: {error}");
            return 1;
        }
    };
    let code = initialize_and_run(session);
    #[cfg(feature = "inspect")]
    if let Some(guard) = inspector {
        guard.finish(code);
    }
    code
}

fn initialize_and_run(session: &mut Session) -> i32 {
    let status = session.initialize();
    if let Some(code) = session.termination_code() {
        return code;
    }
    if status != STATUS_OK {
        session.report(status);
        return 1;
    }
    let status = session.checkpoint();
    if status != STATUS_OK {
        session.report(status);
    }
    session.safepoint();
    run::run(session)
}
