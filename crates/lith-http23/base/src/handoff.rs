//! Endpoints other crates offer to `@typelith/http23`. The offering crate returns [`Handoff::id`] to its own TS package,
//! which wraps it as `{ handoff: id }`; TS passes that to `byteCarrier`, `byteListener`, `quic` or `listenQuic`, which
//! takes the endpoint out, once.
use crate::carrier::{Accept, ByteStream, Datagrams, Duplex, Peer};
use parking_lot::Mutex;
use std::{collections::HashMap, sync::Arc};

enum Offer {
    Stream(ByteStream, Peer),
    Listener(Box<dyn Accept>),
    Datagrams(Arc<dyn Datagrams>),
}

#[derive(Default)]
struct Offers {
    last: u32,
    open: HashMap<u32, Offer>,
}
static OFFERS: Mutex<Option<Offers>> = Mutex::new(None);

/// The number TS carries. Nobody taking it keeps the endpoint open; [`Handoff::revoke`] closes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handoff(u32);

impl Handoff {
    pub fn id(self) -> u32 {
        self.0
    }
    /// Drops the endpoint if it was not taken yet.
    pub fn revoke(self) {
        take(self.0);
    }
}

fn offer(value: Offer) -> Handoff {
    let mut slot = OFFERS.lock();
    let offers = slot.get_or_insert_with(Offers::default);
    loop {
        offers.last = offers.last.wrapping_add(1);
        if offers.last != 0 && !offers.open.contains_key(&offers.last) {
            break;
        }
    }
    offers.open.insert(offers.last, value);
    Handoff(offers.last)
}

fn take(id: u32) -> Option<Offer> {
    OFFERS.lock().as_mut()?.open.remove(&id)
}

/// One byte stream, for `connect(byteCarrier(handle))` or, as the only connection of a server, `serve(byteCarrier(handle))`.
pub fn stream(io: impl Duplex, peer: Peer) -> Handoff {
    offer(Offer::Stream(Box::new(io), peer))
}
/// Incoming byte streams, for `serve(byteListener(handle))`.
pub fn listener(accept: impl Accept) -> Handoff {
    offer(Offer::Listener(Box::new(accept)))
}
/// A datagram socket, for `quic({ socket: handle })` or `listenQuic({ socket: handle })`.
pub fn datagrams(socket: Arc<dyn Datagrams>) -> Handoff {
    offer(Offer::Datagrams(socket))
}

pub(crate) fn take_stream(id: u32) -> Option<(ByteStream, Peer)> {
    take_as(id, |o| match o { Offer::Stream(io, peer) => Ok((io, peer)), other => Err(other) })
}
pub(crate) fn take_listener(id: u32) -> Option<Box<dyn Accept>> {
    take_as(id, |o| match o { Offer::Listener(l) => Ok(l), other => Err(other) })
}
pub(crate) fn take_datagrams(id: u32) -> Option<Arc<dyn Datagrams>> {
    take_as(id, |o| match o { Offer::Datagrams(s) => Ok(s), other => Err(other) })
}

/// An offer of another kind stays where it is: passing a handle to the wrong function must not close it.
fn take_as<T>(id: u32, pick: impl FnOnce(Offer) -> Result<T, Offer>) -> Option<T> {
    let mut slot = OFFERS.lock();
    let open = &mut slot.as_mut()?.open;
    match pick(open.remove(&id)?) {
        Ok(value) => Some(value),
        Err(other) => {
            open.insert(id, other);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_offer_is_taken_once_and_only_as_what_it_is() {
        let (near, _far) = tokio::io::duplex(16);
        let peer = Peer::Stream { label: "test".into() };
        let handle = stream(near, peer.clone());
        assert!(take_listener(handle.id()).is_none());
        assert!(take_datagrams(handle.id()).is_none());
        assert_eq!(take_stream(handle.id()).map(|(_, p)| p), Some(peer.clone()));
        assert!(take_stream(handle.id()).is_none());

        let (near, _far) = tokio::io::duplex(16);
        let revoked = stream(near, peer);
        assert_ne!(revoked, handle);
        revoked.revoke();
        assert!(take_stream(revoked.id()).is_none());
    }
}
