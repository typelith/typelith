//! Scheduling policy contains no raw pointer operations or FFI.
#![forbid(unsafe_code)]
pub mod mailbox;
pub mod port;
pub mod run;
pub mod timer;
use std::sync::{Arc, OnceLock};
use crate::isolate::Reference;

pub(crate) enum Event<'a> { Main(Arc<Reference>), Enter, Leave, Idle(&'a Arc<Reference>) }
pub(crate) static OBSERVER: OnceLock<fn(Event<'_>)> = OnceLock::new();
pub(crate) fn observe(event: Event<'_>) {
    if let Some(observer) = OBSERVER.get() { observer(event); }
}
pub(crate) struct Execution {
    entered: bool,
}
impl Execution {
    /// The caller retains the live count across execution and teardown.
    pub(crate) fn nested(&self) -> Self {
        Self { entered: false }
    }
    pub(crate) fn enter() -> Self {
        let entered = if let Some(observer) = OBSERVER.get() {
            observer(Event::Enter);
            true
        } else {
            false
        };
        Self { entered }
    }
}
impl Drop for Execution {
    fn drop(&mut self) {
        if self.entered {
            observe(Event::Leave);
        }
    }
}
#[derive(Default)]
pub struct State {
    pub timers: timer::Timers<lith_abi::Value>,
    pub ports: port::Ports<lith_abi::Value>,
    pub staging: mailbox::Staging,
    timer_turn: bool,
}

pub(crate) enum Task {
    Call {
        closure: lith_abi::Value,
        removed: bool,
    },
    Message(crate::isolate::messaging::Envelope),
}
impl State {
    pub(crate) fn next(
        &mut self,
        now: u64,
        mailbox: &crate::isolate::messaging::Mailbox,
    ) -> Option<Task> {
        for _ in 0..2 {
            self.timer_turn = !self.timer_turn;
            if self.timer_turn {
                if !self.active() {
                    continue;
                }
                if let Some((closure, removed)) = self.timers.due(now) {
                    return Some(Task::Call { closure, removed });
                }
            } else {
                let bound = |id| self.ports.contains(id);
                if let Some(message) = self.staging.pop(bound).or_else(|| mailbox.pop()) {
                    return Some(Task::Message(message));
                }
            }
        }
        None
    }
    pub fn active(&self) -> bool {
        self.ports.keep_alive() != 0 || self.timers.keep_alive() != 0
    }
}
#[cfg(test)]
mod tests;
