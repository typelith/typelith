//! One macrotask, checkpoint, then GC safepoint. Host separates policy from FFI.
use lith_abi::Status;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HostError;

pub trait Host {
    fn exit_code(&self) -> Option<i32>;
    fn wake_sequence(&self) -> u32;
    fn controls(&mut self);
    fn macrotask(&mut self, now: u64) -> Option<Status>;
    fn checkpoint(&mut self) -> Status;
    fn safepoint(&mut self);
    fn report(&mut self, status: Status);
    fn keep_alive(&self) -> bool;
    /// Runs the program's idle callback (`IDLE_PORT`), if it bound one: the loop is about to end with 0. It runs once.
    fn before_end(&mut self) -> Option<Status>;
    fn close_if_empty(&self) -> bool;
    fn deadline(&mut self) -> Option<u64>;
    /// Return true to recheck work before an indefinite wait.
    fn before_park(&mut self) -> bool { false }
    fn now(&self) -> Result<u64, HostError>;
    fn wait(&self, sequence: u32, deadline: Option<u64>) -> Result<(), HostError>;
}
pub fn run(host: &mut impl Host) -> i32 {
    loop {
        // Snapshot before checking all work: posts between check and wait change
        // the word and make the atomic wait return immediately.
        let sequence = host.wake_sequence();
        host.controls();
        if let Some(code) = host.exit_code() {
            return code;
        }
        let now = match host.now() {
            Ok(now) => now,
            Err(_) => return 1,
        };
        let mut task = host.macrotask(now);
        if task.is_none() && !host.keep_alive() {
            task = host.before_end();
        }
        if let Some(status) = task {
            // What a task throws ends the program there: the jobs that it queued do not run.
            let status = if status == lith_abi::STATUS_OK { host.checkpoint() } else { status };
            if status != lith_abi::STATUS_OK {
                host.report(status);
            }
            host.safepoint();
            continue;
        }
        if !host.keep_alive() && host.close_if_empty() {
            return 0;
        }
        let deadline = host.deadline();
        if deadline.is_none() && host.before_park() {
            continue;
        }
        if host.wait(sequence, deadline).is_err() {
            return 1;
        }
    }
}
