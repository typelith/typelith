//! Worker lifecycle; thread and isolate ownership remain behind safe primitives.
#![forbid(unsafe_code)]
use crate::{
    detached::Detached,
    isolate::{
        messaging::Mailbox,
        scheduling::{ProgramVtable, Session},
        Reference,
    },
    platform::{thread, wait},
};
use std::{panic::{catch_unwind, AssertUnwindSafe}, sync::Arc, vec::Vec};
use core::sync::atomic::{AtomicU32, Ordering};
use crossbeam_queue::SegQueue;
use lith_abi::{PortId, Status, STATUS_INVALID_ARGUMENT, STATUS_OUT_OF_MEMORY};

/// A Worker isolate's link to the isolate that started it (lith:worker): the parent's reference,
/// the parent's port for this Worker (child → parent messages and the exit notice), `workerData` until it is taken.
pub struct Link {
    pub parent: Arc<Reference>,
    pub port: PortId,
    pub data: Option<Detached>,
    pub thread_id: u32,
    /// Same-program Workers inherit the exact immutable layout at spawn.
    pub(crate) image: Option<crate::isolate::units::ProgramHandle>,
}
/// Node's `threadId`: 0 is the main thread, Workers count up from 1 in the process.
static NEXT_THREAD_ID: AtomicU32 = AtomicU32::new(1);
pub fn next_thread_id() -> u32 {
    NEXT_THREAD_ID.fetch_add(1, Ordering::Relaxed)
}

struct Startup {
    result: SegQueue<Result<Arc<Reference>, Status>>,
    word: AtomicU32,
}
pub struct Worker {
    pub reference: Arc<Reference>,
    thread: thread::Thread,
}
impl Worker {
    /// An unlinked isolate on a new thread (runtime tests).
    pub fn spawn(entry: u32) -> Result<Self, Status> {
        Self::start(entry, Vec::new(), None)
    }
    /// A new thread running `entry` of this binary's program in its own isolate; with a link it reports its exit to the parent.
    pub fn start(entry: u32, args: Vec<Vec<u8>>, link: Option<Link>) -> Result<Self, Status> {
        Self::start_with_program(ProgramVtable::main(), entry, args, link)
    }
    /// The same for `program` (a JIT-linked closed-world program, e.g. a MacroWorker): 1 thread = 1 isolate, its own heap.
    pub fn start_with_program(
        program: ProgramVtable,
        entry: u32,
        args: Vec<Vec<u8>>,
        link: Option<Link>,
    ) -> Result<Self, Status> {
        let startup = Arc::new(Startup {
            result: SegQueue::new(),
            word: AtomicU32::new(0),
        });
        let child = startup.clone();
        // Counted live from the parent's call on, not from the child's first instruction: an idle hook that sees one
        // isolate must not apply a patch while this Worker is still starting. Dropped with the closure if the
        // thread never runs.
        #[cfg(test)]
        let _live_test_guard = crate::hot::enter_live_test();
        let live = crate::scheduler::Execution::enter();
        let thread = thread::spawn_owned(move || {
            #[cfg(test)]
            let _live_test_guard = _live_test_guard;
            // A failed startup must still signal its waiting parent. Once live,
            // return the terminal status through the normal Worker exit path.
            let session = catch_unwind(AssertUnwindSafe(|| {
                match link {
                    Some(link) => Session::worker(program, entry, args, link),
                    None => Session::with_program(program, entry, args),
                }
            })).unwrap_or(Err(STATUS_INVALID_ARGUMENT));
            match session {
                Ok(mut session) => {
                    child.result.push(Ok(session.reference()));
                    Mailbox::wake(&child.word);
                    let code = catch_unwind(AssertUnwindSafe(|| crate::entry::execute_live(&mut session, live.nested()))).unwrap_or(1);
                    session.finish(code);
                    drop(live); // Teardown still consults the program image.
                }
                Err(status) => {
                    drop(live);
                    child.result.push(Err(status));
                    Mailbox::wake(&child.word);
                }
            }
        })
        .map_err(|_| STATUS_OUT_OF_MEMORY)?;
        loop {
            let sequence = startup.word.load(Ordering::Acquire);
            if let Some(result) = startup.result.pop() {
                return result.map(|reference| Self { reference, thread });
            }
            if wait::wait(&startup.word, sequence, None).is_err() {
                // Keep the child owned until it finishes even on a platform wait
                // error. Startup publication is a short bounded initialization.
                core::hint::spin_loop();
            }
        }
    }
    pub fn is_finished(&self) -> bool {
        self.thread.is_finished()
    }
    pub fn join(self) -> crate::platform::Result<()> {
        self.thread.join()
    }
}
