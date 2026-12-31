//! A pool belongs to a single client and TLS profile. HTTP/1.1 sockets are
//! checked out exclusively and returned on body EOF; HTTP/2 connections stay
//! registered in the pool so concurrent requests multiplex over one transport.
use super::{AbortOnDrop, H2Sender, H1Sender};
use parking_lot::Mutex;
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::Instant;

const MAX_IDLE: usize = 32;
const PER_ORIGIN: usize = 4;
const IDLE: Duration = Duration::from_secs(30);

#[derive(Clone, PartialEq, Eq, Debug)]
pub(super) struct Origin {
    pub tls: bool,
    pub host: String,
    pub port: u16,
}

pub(super) struct H1Connection {
    pub sender: H1Sender,
    pub _task: Arc<AbortOnDrop>,
}

struct IdleH1 {
    origin: Origin,
    connection: H1Connection,
    deadline: Instant,
}

struct SharedH2 {
    origin: Origin,
    sender: H2Sender,
    task: Arc<AbortOnDrop>,
    deadline: Instant,
}

pub(super) enum CheckedOut {
    H1(H1Connection),
    H2(H2Sender, H2Use),
}

/// A request's hold on a shared HTTP/2 connection. Its idle time starts again when the last one goes.
pub(super) struct H2Use {
    pool: Pool,
    origin: Origin,
    task: Option<Arc<AbortOnDrop>>,
}

impl H2Use {
    pub(super) fn new(pool: &Pool, origin: Origin, task: Arc<AbortOnDrop>) -> Self {
        Self { pool: pool.clone(), origin, task: Some(task) }
    }
}

impl Drop for H2Use {
    fn drop(&mut self) {
        // before the lock, so that the sweeper counts this use as over
        self.task.take();
        let mut state = self.pool.0.lock();
        if let Some(entry) = state.h2.iter_mut().find(|x| x.origin == self.origin) {
            entry.deadline = Instant::now() + IDLE;
            state.changed.notify_one();
        }
    }
}

#[derive(Default)]
struct State {
    idle: VecDeque<IdleH1>,
    h2: Vec<SharedH2>,
    sweeping: bool,
    /// Wakes the sweeper: an entry may have a deadline again, or the pool is gone.
    changed: Arc<Notify>,
}

impl Drop for State {
    fn drop(&mut self) {
        self.changed.notify_one();
    }
}

/// Clone to share one client's sockets across requests.
#[derive(Clone, Default)]
pub struct Pool(Arc<Mutex<State>>);

impl Pool {
    pub(super) fn take(&self, origin: &Origin) -> Option<CheckedOut> {
        let now = Instant::now();
        let mut state = self.0.lock();
        state.h2.retain(|entry| !entry.sender.is_closed() && (Arc::strong_count(&entry.task) > 1 || entry.deadline > now));
        if let Some(entry) = state.h2.iter_mut().find(|x| x.origin == *origin) {
            entry.deadline = now + IDLE;
            return Some(CheckedOut::H2(entry.sender.clone(), H2Use::new(self, origin.clone(), entry.task.clone())));
        }
        while let Some(i) = state.idle.iter().rposition(|x| x.origin == *origin) {
            let entry = state.idle.remove(i).unwrap();
            if entry.deadline > now && !entry.connection.sender.is_closed() {
                return Some(CheckedOut::H1(entry.connection));
            }
        }
        None
    }

    pub(super) fn share_h2(&self, origin: Origin, sender: H2Sender, task: Arc<AbortOnDrop>) {
        if sender.is_closed() {
            return;
        }
        let mut state = self.0.lock();
        let now = Instant::now();
        state.h2.retain(|entry| !entry.sender.is_closed() && entry.origin != origin);
        if state.h2.len() >= MAX_IDLE {
            state.h2.remove(0);
        }
        let deadline = now + IDLE;
        state.h2.push(SharedH2 { origin, sender, task, deadline });
        self.ensure_sweeper(&mut state);
    }

    fn put_h1(&self, origin: Origin, connection: H1Connection) {
        if connection.sender.is_closed() {
            return;
        }
        let mut state = self.0.lock();
        if state.idle.iter().filter(|x| x.origin == origin).count() >= PER_ORIGIN {
            return;
        }
        if state.idle.len() == MAX_IDLE {
            state.idle.pop_front();
        }
        let deadline = Instant::now() + IDLE;
        state.idle.push_back(IdleH1 { origin, connection, deadline });
        self.ensure_sweeper(&mut state);
    }

    fn ensure_sweeper(&self, state: &mut State) {
        if state.sweeping {
            state.changed.notify_one();
            return;
        }
        state.sweeping = true;
        let weak = Arc::downgrade(&self.0);
        let changed = state.changed.clone();
        // Just one task per pool. Never keep a client alive to reap it.
        tokio::spawn(async move {
            loop {
                let next = {
                    let Some(pool) = weak.upgrade() else { return };
                    let mut state = pool.lock();
                    let now = Instant::now();
                    while state.idle.front().is_some_and(|x| x.deadline <= now) {
                        state.idle.pop_front();
                    }
                    state.h2.retain(|entry| !entry.sender.is_closed() && (Arc::strong_count(&entry.task) > 1 || entry.deadline > now));
                    // a connection in use has no deadline: the end of its last use notifies
                    let shared = state.h2.iter().filter(|x| Arc::strong_count(&x.task) == 1).map(|x| x.deadline);
                    state.idle.front().map(|x| x.deadline).into_iter().chain(shared).min()
                };
                match next {
                    Some(deadline) => tokio::select! {
                        _ = tokio::time::sleep_until(deadline) => {}
                        _ = changed.notified() => {}
                    },
                    None => changed.notified().await,
                }
            }
        });
    }
}

pub(super) enum LeaseKind {
    PoolH1 {
        pool: Pool,
        origin: Origin,
        connection: H1Connection,
        reusable: bool,
    },
    PoolH2 { _use: H2Use },
    Session {
        _task: Arc<AbortOnDrop>,
    },
}

/// Only successful EOF returns an HTTP/1.1 connection to the pool.
pub(super) struct Lease(pub(super) LeaseKind);

impl Lease {
    pub fn complete(self) {
        match self.0 {
            LeaseKind::PoolH1 { pool, origin, connection, reusable } => {
                if reusable {
                    pool.put_h1(origin, connection);
                }
            }
            LeaseKind::PoolH2 { .. } | LeaseKind::Session { .. } => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{handshake_io, HandshakeResult};
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test(start_paused = true)]
    async fn a_shared_connection_lasts_while_it_is_used_and_then_one_idle_time() {
        let (near, mut far) = tokio::io::duplex(1 << 16);
        let HandshakeResult::H2(sender, task) = handshake_io(Box::new(near), true, "peer", None, None).await.unwrap() else { panic!("h2") };
        let (pool, origin) = (Pool::default(), Origin { tls: true, host: "peer".into(), port: 443 });
        pool.share_h2(origin.clone(), sender, task);
        let used = pool.take(&origin).expect("shared");
        let mut sent = Vec::new();
        let mut closed = std::pin::pin!(far.read_to_end(&mut sent));
        assert!(tokio::time::timeout(IDLE * 4, &mut closed).await.is_err(), "closed under a request");
        drop(used);
        assert!(tokio::time::timeout(IDLE - Duration::from_secs(1), &mut closed).await.is_err(), "closed at once");
        tokio::time::timeout(Duration::from_secs(2), closed).await.expect("kept when idle").unwrap();
    }
}
