//! A pool belongs to a single client and TLS profile. HTTP/1.1 sockets are
//! checked out exclusively and returned on body EOF; HTTP/2 connections stay
//! registered in the pool so concurrent requests multiplex over one transport.
use super::{AbortOnDrop, H2Sender, H1Sender};
use parking_lot::Mutex;
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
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
    H2(H2Sender, Arc<AbortOnDrop>),
}

#[derive(Default)]
struct State {
    idle: VecDeque<IdleH1>,
    h2: Vec<SharedH2>,
    sweeping: bool,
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
            return Some(CheckedOut::H2(entry.sender.clone(), entry.task.clone()));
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
        self.ensure_sweeper(&mut state, deadline);
    }

    pub(super) fn touch_h2(&self, origin: &Origin) {
        let mut state = self.0.lock();
        let deadline = Instant::now() + IDLE;
        if let Some(entry) = state.h2.iter_mut().find(|x| x.origin == *origin) {
            entry.deadline = deadline;
            self.ensure_sweeper(&mut state, deadline);
        }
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
        self.ensure_sweeper(&mut state, deadline);
    }

    fn ensure_sweeper(&self, state: &mut State, mut deadline: Instant) {
        if state.sweeping {
            return;
        }
        state.sweeping = true;
        let weak = Arc::downgrade(&self.0);
        // Just one timer per pool. Never keep a client alive to reap it.
        tokio::spawn(async move {
            loop {
                tokio::time::sleep_until(deadline).await;
                let Some(pool) = weak.upgrade() else { return };
                let mut state = pool.lock();
                let now = Instant::now();
                while state.idle.front().is_some_and(|x| x.deadline <= now) {
                    state.idle.pop_front();
                }
                state.h2.retain(|entry| !entry.sender.is_closed() && (Arc::strong_count(&entry.task) > 1 || entry.deadline > now));
                let next_h1 = state.idle.front().map(|x| x.deadline);
                let next_h2 = state.h2.iter().map(|x| x.deadline).min();
                let next = match (next_h1, next_h2) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (Some(a), None) => Some(a),
                    (None, Some(b)) => Some(b),
                    (None, None) => None,
                };
                let Some(next) = next else {
                    state.sweeping = false;
                    return;
                };
                deadline = next.max(now + Duration::from_millis(50));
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
    PoolH2 {
        pool: Pool,
        origin: Origin,
        _task: Arc<AbortOnDrop>,
    },
    Session {
        _task: Arc<AbortOnDrop>,
    },
}

/// Only successful EOF returns an HTTP/1.1 connection to the pool or refreshes
/// an HTTP/2 connection's idle deadline.
pub(super) struct Lease(pub(super) LeaseKind);

impl Lease {
    pub fn complete(self) {
        match self.0 {
            LeaseKind::PoolH1 { pool, origin, connection, reusable } => {
                if reusable {
                    pool.put_h1(origin, connection);
                }
            }
            LeaseKind::PoolH2 { pool, origin, .. } => {
                pool.touch_h2(&origin);
            }
            LeaseKind::Session { .. } => {}
        }
    }
}
