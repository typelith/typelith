//! A pool belongs to a single client and TLS profile. There is no proxy
//! transport or client certificate selection in this HTTP/1 connector.
use super::{AbortOnDrop, Sender};
use std::collections::VecDeque;
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

const MAX_IDLE: usize = 32;
const PER_ORIGIN: usize = 4;
const IDLE: Duration = Duration::from_secs(30);

#[derive(PartialEq, Eq)]
pub(super) struct Origin {
    pub tls: bool,
    pub host: String,
    pub port: u16,
}

pub(super) struct Connection {
    pub sender: Sender,
    pub _task: AbortOnDrop,
}

struct Idle {
    origin: Origin,
    connection: Connection,
    deadline: Instant,
}

#[derive(Default)]
struct State {
    idle: VecDeque<Idle>,
    sweeping: bool,
}

/// Clone to share one client's idle sockets. Checked-out sockets are exclusive.
#[derive(Clone, Default)]
pub struct Pool(Arc<Mutex<State>>);

impl Pool {
    pub(super) fn take(&self, origin: &Origin) -> Option<Connection> {
        let mut state = self.0.lock();
        while let Some(i) = state.idle.iter().rposition(|x| x.origin == *origin) {
            let entry = state.idle.remove(i).unwrap();
            if entry.deadline > Instant::now() && !entry.connection.sender.is_closed() {
                return Some(entry.connection);
            }
        }
        None
    }

    fn put(&self, origin: Origin, connection: Connection) {
        if connection.sender.is_closed() { return; }
        let mut state = self.0.lock();
        if state.idle.iter().filter(|x| x.origin == origin).count() >= PER_ORIGIN {
            return;
        }
        if state.idle.len() == MAX_IDLE { state.idle.pop_front(); }
        let mut deadline = Instant::now() + IDLE;
        state.idle.push_back(Idle { origin, connection, deadline });
        if state.sweeping { return; }
        state.sweeping = true;
        let weak = Arc::downgrade(&self.0);
        // Just one timer per pool. Never keep a client alive to reap it.
        tokio::spawn(async move {
            loop {
                tokio::time::sleep_until(deadline).await;
                let Some(pool) = weak.upgrade() else { return };
                let mut state = pool.lock();
                while state.idle.front().is_some_and(|x| x.deadline <= Instant::now()) {
                    state.idle.pop_front();
                }
                let Some(first) = state.idle.front() else {
                    state.sweeping = false;
                    return;
                };
                deadline = first.deadline;
            }
        });
    }
}

/// Only successful EOF returns a connection. Dropping an unfinished response,
/// an error or cancellation drops the driver and its transport.
pub(super) struct Lease {
    pub pool: Pool,
    pub origin: Origin,
    pub connection: Connection,
    pub reusable: bool,
}

impl Lease {
    pub fn complete(self) {
        if self.reusable { self.pool.put(self.origin, self.connection); }
    }
}
