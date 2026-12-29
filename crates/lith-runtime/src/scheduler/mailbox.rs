//! Staging is owner-thread policy; the by-value MPSC queue is an isolate primitive.
//! Neither has a limit of its own: a message is never dropped while its receiver lives.
use crate::isolate::messaging::Envelope;
use std::{collections::VecDeque, vec::Vec};
use lith_abi::{PortId, FIRST_DYNAMIC_PORT};
pub struct Staging {
    ports: Vec<VecDeque<Envelope>>,
    cursor: usize,
}
impl Default for Staging {
    fn default() -> Self {
        Self {
            ports: (0..FIRST_DYNAMIC_PORT).map(|_| VecDeque::new()).collect(),
            cursor: 1,
        }
    }
}
impl Staging {
    pub fn push(&mut self, message: Envelope) {
        let index = message.port().0 as usize;
        assert!(index > 0 && index < FIRST_DYNAMIC_PORT as usize);
        self.ports[index].push_back(message);
    }
    pub fn pop(&mut self, mut bound: impl FnMut(PortId) -> bool) -> Option<Envelope> {
        for _ in 1..FIRST_DYNAMIC_PORT {
            let index = self.cursor;
            self.cursor = self.cursor % (FIRST_DYNAMIC_PORT as usize - 1) + 1;
            if bound(PortId(index as u64)) {
                if let Some(message) = self.ports[index].pop_front() {
                    return Some(message);
                }
            }
        }
        None
    }
}
