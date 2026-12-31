//! What the program has to say to the client, until the sender thread has written it. The program only enqueues, so a client
//! that stops reading never stops it.
use lith_core::dev_link::{Sender, Stopper};
use parking_lot::{Condvar, Mutex};
use std::{
    collections::{BTreeMap, VecDeque},
    io,
    time::Duration,
};

/// Bytes that may wait. One item is taken also when it is larger.
pub(crate) const LIMIT: usize = 8 << 20;
/// The end of the program waits this long for a client that takes nothing.
const STALL: Duration = Duration::from_secs(10);
const REFUSED: &str = "the client does not read, and 8 MB of replies and state wait for it";

type Write<'a> = &'a mut dyn FnMut(Vec<u8>) -> io::Result<()>;
pub(crate) enum Body {
    Frame(Vec<u8>),
    /// Frames that the sender thread makes, one at a time.
    Later(Box<dyn FnOnce(Write<'_>) -> io::Result<()> + Send>),
}
/// Who an event was for; `None` is everybody.
pub(crate) type Owners = Vec<Option<String>>;

struct Item {
    order: u64,
    body: Body,
    size: usize,
    /// An event of a stream names whom to tell when it is left out. Nothing else is ever left out.
    lossy: Option<Owners>,
}

#[derive(Default)]
struct State {
    kept: VecDeque<Item>,
    lossy: VecDeque<Item>,
    bytes: usize,
    order: u64,
    lost: BTreeMap<Option<String>, u64>,
    open: bool,
    ending: bool,
    done: bool,
    written: u64,
    /// Questions whether everything was read, and answers to them.
    asked: u64,
    answered: u64,
    /// The program is about to end: nothing it is asked to do will be done.
    leaving: bool,
    refusal: Option<&'static str>,
    socket: Option<Box<dyn Stopper>>,
}

impl State {
    fn count(&mut self, owners: Owners) {
        for owner in owners {
            *self.lost.entry(owner).or_default() += 1;
        }
    }

    fn close(&mut self) {
        self.open = false;
        self.kept.clear();
        self.lossy.clear();
        self.bytes = 0;
        if let Some(socket) = self.socket.take() {
            socket.stop();
        }
    }

    fn append(&mut self, body: Body, size: usize, lossy: Option<Owners>) {
        self.order += 1;
        self.bytes += size;
        let item = Item { order: self.order, body, size, lossy };
        match item.lossy {
            Some(_) => self.lossy.push_back(item),
            None => self.kept.push_back(item),
        }
    }

    fn next(&mut self) -> Option<Item> {
        let lossy = self.lossy.front().map(|i| i.order);
        let queue = match (self.kept.front(), lossy) {
            (Some(kept), Some(order)) if order < kept.order => &mut self.lossy,
            (None, _) => &mut self.lossy,
            _ => &mut self.kept,
        };
        let item = queue.pop_front()?;
        self.bytes -= item.size;
        Some(item)
    }
}

#[derive(Default)]
pub(crate) struct Queue {
    state: Mutex<State>,
    changed: Condvar,
}

impl Queue {
    pub(crate) fn open(&self, socket: Box<dyn Stopper>) {
        let mut s = self.state.lock();
        s.open = true;
        s.socket = Some(socket);
    }

    pub(crate) fn push(&self, body: Body, size: usize, lossy: Option<Owners>) -> io::Result<()> {
        let mut s = self.state.lock();
        if !s.open || s.ending {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        while s.bytes + size > LIMIT {
            let Some(old) = s.lossy.pop_front() else { break };
            s.bytes -= old.size;
            s.count(old.lossy.unwrap_or_default());
        }
        match lossy {
            // Only what has to arrive is left.
            Some(owners) if s.bytes > 0 && s.bytes + size > LIMIT => s.count(owners),
            None if s.bytes >= LIMIT => {
                s.refusal = Some(REFUSED);
                s.close();
                self.changed.notify_all();
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            lossy => s.append(body, size, lossy),
        }
        self.changed.notify_all();
        Ok(())
    }

    /// An event that no queue could take.
    pub(crate) fn lost(&self, owners: Owners) {
        self.state.lock().count(owners);
    }

    pub(crate) fn close(&self) {
        self.state.lock().close();
        self.changed.notify_all();
    }

    /// Waits until the client has read all that was queued before, which its answer to `question` says. Writing it is not
    /// enough: a client that sends something to a process that has ended loses what it has not read. False: it took
    /// nothing for `STALL` while something was left to write, or the lock is one that the thread ending the process holds itself.
    pub(crate) fn drain(&self, question: Vec<u8>) -> bool {
        let Some(mut s) = self.state.try_lock_for(STALL) else { return false };
        if !s.open || s.ending {
            return true;
        }
        s.leaving = true;
        s.asked += 1;
        let mine = s.asked;
        s.append(Body::Frame(question), 0, None);
        self.changed.notify_all();
        while s.open && s.answered < mine {
            let written = s.written;
            if self.changed.wait_for(&mut s, STALL).timed_out() && s.written == written {
                // A client that took all but does not answer still gets the last records.
                return s.kept.is_empty() && s.lossy.is_empty();
            }
        }
        true
    }

    pub(crate) fn answered(&self) {
        self.state.lock().answered += 1;
        self.changed.notify_all();
    }

    pub(crate) fn leaving(&self) -> bool {
        self.state.lock().leaving
    }

    /// Takes `frames` as the last ones and waits until the sender has written everything.
    pub(crate) fn end(&self, frames: impl IntoIterator<Item = Vec<u8>>) {
        let mut s = self.state.lock();
        if !s.open || s.ending {
            return;
        }
        for frame in frames {
            s.append(Body::Frame(frame), 0, None);
        }
        s.ending = true;
        self.changed.notify_all();
        while !s.done {
            let written = s.written;
            if self.changed.wait_for(&mut s, STALL).timed_out() && s.written == written {
                s.close();
                self.changed.notify_all();
                return;
            }
        }
    }

    /// The sender thread. `lost` writes the record that tells an owner what was left out before the next item.
    pub(crate) fn send_all(&self, mut tx: Box<dyn Sender>, lost: impl Fn(Option<&str>, u64) -> io::Result<Vec<u8>>) {
        let mut send = |frame: Vec<u8>| {
            tx.send(&frame)?;
            self.state.lock().written += 1;
            self.changed.notify_all();
            Ok(())
        };
        let complete = loop {
            let (left_out, item) = {
                let mut s = self.state.lock();
                while s.open && !s.ending && s.kept.is_empty() && s.lossy.is_empty() {
                    self.changed.wait(&mut s);
                }
                if !s.open {
                    break false;
                }
                let Some(item) = s.next() else { break true };
                (std::mem::take(&mut s.lost), item)
            };
            let result = left_out
                .into_iter()
                .try_for_each(|(owner, count)| send(lost(owner.as_deref(), count)?))
                .and_then(|()| match item.body {
                    Body::Frame(frame) => send(frame),
                    Body::Later(make) => make(&mut send),
                });
            if result.is_err() {
                break false;
            }
        };
        if complete {
            let _ = tx.close();
        }
        let mut s = self.state.lock();
        s.close();
        s.done = true;
        self.changed.notify_all();
        if let Some(reason) = s.refusal {
            drop(s);
            eprintln!("lith inspector: closed the connection: {reason}");
        }
    }
}
