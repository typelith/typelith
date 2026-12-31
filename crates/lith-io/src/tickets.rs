//! One-shot tickets for the readers and writers that TS hands from one native operation to the next.

use parking_lot::Mutex;
use std::collections::BTreeMap;
use tokio::io::{AsyncRead, AsyncWrite};

/// A reliable, ordered bidirectional byte stream. Dropping closes both directions; `poll_shutdown` finishes writes.
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin + 'static {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin + 'static> Duplex for T {}
pub type ByteStream = Box<dyn Duplex>;
pub type ByteRead = Box<dyn AsyncRead + Send + Unpin + 'static>;
pub type ByteWrite = Box<dyn AsyncWrite + Send + Unpin + 'static>;

enum Endpoint {
    Read(ByteRead),
    Write(ByteWrite),
}

/// The last number given out, and what has not been taken. 0 is no ticket.
static OFFERED: Mutex<(u32, BTreeMap<u32, Endpoint>)> = Mutex::new((0, BTreeMap::new()));

fn put(endpoint: Endpoint) -> u32 {
    let mut offered = OFFERED.lock();
    let (last, table) = &mut *offered;
    loop {
        *last = last.wrapping_add(1);
        if *last != 0 && !table.contains_key(last) {
            table.insert(*last, endpoint);
            return *last;
        }
    }
}

/// Removes the endpoint only if it is of the wanted kind.
fn take<T>(id: u32, open: fn(Endpoint) -> Result<T, Endpoint>) -> Option<T> {
    let mut offered = OFFERED.lock();
    match open(offered.1.remove(&id)?) {
        Ok(value) => Some(value),
        Err(other) => {
            offered.1.insert(id, other);
            None
        }
    }
}

pub fn put_read(reader: impl AsyncRead + Send + Unpin + 'static) -> u32 {
    put(Endpoint::Read(Box::new(reader)))
}

pub fn put_write(writer: impl AsyncWrite + Send + Unpin + 'static) -> u32 {
    put(Endpoint::Write(Box::new(writer)))
}

pub fn take_read(id: u32) -> Option<ByteRead> {
    take(id, |endpoint| match endpoint {
        Endpoint::Read(reader) => Ok(reader),
        other => Err(other),
    })
}

pub fn take_write(id: u32) -> Option<ByteWrite> {
    take(id, |endpoint| match endpoint {
        Endpoint::Write(writer) => Ok(writer),
        other => Err(other),
    })
}

/// Drops the endpoint of a ticket that is given up.
pub fn revoke(id: u32) {
    // dropped after the lock: an endpoint may give up another ticket when it goes
    let endpoint = OFFERED.lock().1.remove(&id);
    drop(endpoint);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ticket_is_taken_once_and_as_what_it_is() {
        let id = put_read(std::io::Cursor::new(Vec::new()));
        assert!(take_write(id).is_none());
        assert!(take_read(id).is_some());
        assert!(take_read(id).is_none());
        let id = put_write(Vec::new());
        revoke(id);
        assert!(take_write(id).is_none());
    }
}
