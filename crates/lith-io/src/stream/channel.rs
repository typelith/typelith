//! Byte-weighted bounded item channel (`LithFormal.Stream`).
//!
//! Tokio's `mpsc::channel(n)` bounds only item count, so a few large items can
//! exceed `NATIVE_BUDGET` and the 8 MiB stream RSS ceiling. This module charges
//! every item by its byte weight against `budget <= NATIVE_BUDGET`:
//!
//! - `LithFormal.Stream.preserves`: every `reserve`, `publish`, `deliver`, and
//!   `ack` transition preserves `reserved + queued + in_flight <= budget`.
//! - `LithFormal.Stream.nativeBudget`: starting from `(0, 0, 0)`, every finite
//!   trace satisfies `queued <= used <= budget`.
//! - `LithFormal.Stream.release`: every `ack` releases `in_flight` bytes and
//!   increases `budget - used` monotonically, waking blocked producers.
//!
//! A secondary slot cap (`MAX_CHANNEL_ITEMS`) bounds 0-byte items without
//! weakening any byte invariant.
#![forbid(unsafe_code)]

use super::{Result, NATIVE_BUDGET};
use lith_core::{
    kernel::{Error, OwnedBytes},
};
use parking_lot::Mutex;
use std::{
    collections::VecDeque,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll, Waker},
};

/// Upper bound on concurrently live items (reserved + queued + in-flight) so
/// zero-weight items cannot grow the queue without bound.
pub const MAX_CHANNEL_ITEMS: usize = 4096;

/// Byte weight of an item buffered inside a byte-budgeted [`ItemChannel`](super::ItemChannel).
///
/// Used by [`channel`] to charge every item against `budget <= NATIVE_BUDGET`
/// (`LithFormal.Stream.preserves`, `LithFormal.Stream.nativeBudget`).
pub trait Weight {
    fn byte_weight(&self) -> usize;
}

impl Weight for Vec<u8> {
    fn byte_weight(&self) -> usize { self.capacity() }
}
impl Weight for String {
    fn byte_weight(&self) -> usize { self.capacity() }
}
impl Weight for Box<[u8]> {
    fn byte_weight(&self) -> usize { self.len() }
}
impl Weight for Box<str> {
    fn byte_weight(&self) -> usize { self.len() }
}
impl Weight for OwnedBytes {
    fn byte_weight(&self) -> usize { self.len() }
}
#[cfg(feature = "net")]
impl Weight for bytes::Bytes {
    fn byte_weight(&self) -> usize { self.len() }
}
impl<T: Weight> Weight for Option<T> {
    fn byte_weight(&self) -> usize { self.as_ref().map_or(0, Weight::byte_weight) }
}
impl<A: Weight, B: Weight> Weight for (A, B) {
    fn byte_weight(&self) -> usize { self.0.byte_weight().saturating_add(self.1.byte_weight()) }
}

macro_rules! impl_scalar_weight {
    ($($t:ty),+ $(,)?) => {
        $(
            impl Weight for $t {
                fn byte_weight(&self) -> usize { std::mem::size_of::<Self>() }
            }
        )+
    };
}
impl_scalar_weight!((), bool, u8, i8, u16, i16, u32, i32, u64, i64, u128, i128, usize, isize, f32, f64);

/// Point-in-time snapshot of a byte-weighted channel's accounting state,
/// matching `LithFormal.Stream.Channel`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BudgetSnapshot {
    pub budget: usize,
    pub reserved: usize,
    pub queued: usize,
    pub in_flight: usize,
    pub queued_items: usize,
}
impl BudgetSnapshot {
    pub fn used(&self) -> usize { self.reserved + self.queued + self.in_flight }
    pub fn free(&self) -> usize { self.budget - self.used() }
}

trait AckTarget: Send + Sync {
    fn ack(&self, bytes: usize);
}

pub(crate) struct InFlightPermit {
    core: Arc<dyn AckTarget>,
    bytes: usize,
    armed: bool,
}
impl Drop for InFlightPermit {
    fn drop(&mut self) {
        if self.armed {
            self.armed = false;
            self.core.ack(self.bytes);
        }
    }
}

/// An item delivered from an [`ItemChannel`](super::ItemChannel), holding its
/// `in_flight` byte reservation until acknowledged (`LithFormal.Stream.release`).
pub struct Delivery<T> {
    item: T,
    ack: Option<InFlightPermit>,
}
impl<T> Delivery<T> {
    pub(crate) fn unbudgeted(item: T) -> Self { Self { item, ack: None } }
    pub fn item(&self) -> &T { &self.item }
    /// Return the item and release its `in_flight` byte credit immediately.
    pub fn ack(self) -> T {
        let Self { item, ack } = self;
        drop(ack);
        item
    }
    pub(crate) fn into_parts(self) -> (T, Option<InFlightPermit>) { (self.item, self.ack) }
}

pub(crate) trait ItemStream<T>: Send {
    fn poll_next_delivery(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Delivery<T>>>>;
    fn budget_snapshot(&self) -> Option<BudgetSnapshot> { None }
}

pub(crate) struct UnbudgetedStream<S>(pub(crate) Pin<Box<S>>);
impl<T, S: futures_core::Stream<Item = Result<T>> + Send + 'static> ItemStream<T> for UnbudgetedStream<S> {
    fn poll_next_delivery(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Delivery<T>>>> {
        self.0.as_mut().poll_next(cx).map(|opt| opt.map(|res| res.map(Delivery::unbudgeted)))
    }
}

fn gone() -> Error { Error::Message("the channel's stream is gone".into()) }
fn oversized(weight: usize, budget: usize) -> Error {
    Error::Message(format!("item byte weight ({weight}) exceeds channel budget ({budget})"))
}

struct State<T> {
    budget: usize,
    max_items: usize,
    reserved: usize,
    queued: usize,
    in_flight: usize,
    slots: usize,
    queue: VecDeque<(T, usize)>,
    closed_tx: bool,
    closed_rx: bool,
    tx_waker: Option<Waker>,
    rx_waker: Option<Waker>,
}
impl<T> State<T> {
    fn used(&self) -> usize { self.reserved + self.queued + self.in_flight }
    fn can_reserve(&self, bytes: usize) -> bool {
        self.slots < self.max_items
            && self.used().checked_add(bytes).is_some_and(|next| next <= self.budget)
    }
    fn snapshot(&self) -> BudgetSnapshot {
        BudgetSnapshot {
            budget: self.budget,
            reserved: self.reserved,
            queued: self.queued,
            in_flight: self.in_flight,
            queued_items: self.queue.len(),
        }
    }
}

struct BudgetCore<T> {
    state: Mutex<State<T>>,
}
impl<T: Send + 'static> BudgetCore<T> {
    fn new(budget: usize) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State {
                budget: budget.clamp(1, NATIVE_BUDGET),
                max_items: MAX_CHANNEL_ITEMS,
                reserved: 0,
                queued: 0,
                in_flight: 0,
                slots: 0,
                queue: VecDeque::new(),
                closed_tx: false,
                closed_rx: false,
                tx_waker: None,
                rx_waker: None,
            }),
        })
    }

    fn poll_has_credit(&self, cx: &mut Context<'_>) -> Poll<Result<()>> {
        let mut s = self.state.lock();
        if s.closed_rx {
            return Poll::Ready(Err(gone()));
        }
        if s.slots < s.max_items && s.used() < s.budget {
            return Poll::Ready(Ok(()));
        }
        s.tx_waker = Some(cx.waker().clone());
        Poll::Pending
    }

    // LithFormal.Stream.preserves / nativeBudget: reserve -> publish only when
    // used + bytes <= budget. If free credit is smaller than `bytes`, return
    // `Some((item, bytes))` so the sink stages it without entering the queue.
    fn try_publish(&self, item: T, bytes: usize) -> Result<Option<Box<(T, usize)>>> {
        let (result, wake) = {
            let mut s = self.state.lock();
            if s.closed_rx {
                return Err(gone());
            }
            if bytes > s.budget {
                return Err(oversized(bytes, s.budget));
            }
            if s.can_reserve(bytes) {
                s.reserved += bytes;
                s.slots += 1;
                s.reserved -= bytes;
                s.queued += bytes;
                debug_assert!(s.queued <= s.used() && s.used() <= s.budget);
                s.queue.push_back((item, bytes));
                (None, s.rx_waker.take())
            } else {
                (Some(Box::new((item, bytes))), None)
            }
        };
        if let Some(w) = wake { w.wake(); }
        Ok(result)
    }

    fn poll_publish_staged(&self, staged: &mut Option<Box<(T, usize)>>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        let Some(entry) = staged.as_deref() else { return Poll::Ready(Ok(())); };
        let bytes = entry.1;
        let wake = {
            let mut s = self.state.lock();
            if s.closed_rx {
                *staged = None;
                return Poll::Ready(Err(gone()));
            }
            if bytes > s.budget {
                *staged = None;
                return Poll::Ready(Err(oversized(bytes, s.budget)));
            }
            if !s.can_reserve(bytes) {
                s.tx_waker = Some(cx.waker().clone());
                return Poll::Pending;
            }
            let (item, bytes) = *staged.take().expect("staged item present");
            s.reserved += bytes;
            s.slots += 1;
            s.reserved -= bytes;
            s.queued += bytes;
            debug_assert!(s.queued <= s.used() && s.used() <= s.budget);
            s.queue.push_back((item, bytes));
            s.rx_waker.take()
        };
        if let Some(w) = wake { w.wake(); }
        Poll::Ready(Ok(()))
    }

    fn close_tx(&self) {
        let wake = {
            let mut s = self.state.lock();
            s.closed_tx = true;
            s.rx_waker.take()
        };
        if let Some(w) = wake { w.wake(); }
    }

    fn close_rx(&self) {
        let (drained, wake) = {
            let mut s = self.state.lock();
            s.closed_rx = true;
            let drained = std::mem::take(&mut s.queue);
            let freed_bytes: usize = drained.iter().map(|&(_, w)| w).sum();
            s.queued -= freed_bytes;
            s.slots -= drained.len();
            (drained, s.tx_waker.take())
        };
        drop(drained);
        if let Some(w) = wake { w.wake(); }
    }

    fn poll_deliver(self: &Arc<Self>, cx: &mut Context<'_>) -> Poll<Option<Delivery<T>>> {
        let mut s = self.state.lock();
        if let Some((item, bytes)) = s.queue.pop_front() {
            // LithFormal.Stream.preserves: deliver transfers `bytes` from queued to in_flight.
            s.queued -= bytes;
            s.in_flight += bytes;
            debug_assert!(s.queued <= s.used() && s.used() <= s.budget);
            let permit = InFlightPermit { core: self.clone(), bytes, armed: true };
            return Poll::Ready(Some(Delivery { item, ack: Some(permit) }));
        }
        if s.closed_tx {
            return Poll::Ready(None);
        }
        s.rx_waker = Some(cx.waker().clone());
        Poll::Pending
    }

    fn snapshot(&self) -> BudgetSnapshot {
        self.state.lock().snapshot()
    }
}

impl<T: Send + 'static> AckTarget for BudgetCore<T> {
    fn ack(&self, bytes: usize) {
        // LithFormal.Stream.release: releasing `in_flight` increases free credit
        // monotonically (`budget - used' = budget - used + bytes`).
        let wake = {
            let mut s = self.state.lock();
            s.in_flight -= bytes;
            s.slots -= 1;
            s.tx_waker.take()
        };
        if let Some(w) = wake { w.wake(); }
    }
}

// A terminal error never competes for byte budget. The oneshot registers
// its own waker even when the data queue is empty.
type ErrorSlot = tokio::sync::oneshot::Receiver<Error>;

pub(crate) struct ChannelSink<T: Send + 'static> {
    core: Arc<BudgetCore<T>>,
    weight: Box<dyn Fn(&T) -> usize + Send + Sync>,
    staged: Option<Box<(T, usize)>>,
}
impl<T: Send + 'static> Drop for ChannelSink<T> {
    fn drop(&mut self) { self.core.close_tx(); }
}
impl<T: Send + 'static> futures_sink::Sink<T> for ChannelSink<T> {
    type Error = Error;
    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        let this = self.as_mut().get_mut();
        std::task::ready!(this.core.poll_publish_staged(&mut this.staged, cx))?;
        this.core.poll_has_credit(cx)
    }
    fn start_send(mut self: Pin<&mut Self>, item: T) -> Result<()> {
        let this = self.as_mut().get_mut();
        if this.staged.is_some() {
            return Err(Error::Message("channel sink not ready for send".into()));
        }
        let bytes = (this.weight)(&item);
        this.staged = this.core.try_publish(item, bytes)?;
        Ok(())
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        let this = self.as_mut().get_mut();
        this.core.poll_publish_staged(&mut this.staged, cx)
    }
    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        let this = self.as_mut().get_mut();
        std::task::ready!(this.core.poll_publish_staged(&mut this.staged, cx))?;
        this.core.close_tx();
        Poll::Ready(Ok(()))
    }
}

pub(crate) struct ChannelStream<T: Send + 'static> {
    core: Arc<BudgetCore<T>>,
    error: Option<ErrorSlot>,
    done: bool,
}
impl<T: Send + 'static> Drop for ChannelStream<T> {
    fn drop(&mut self) { self.core.close_rx(); }
}
impl<T: Send + 'static> ItemStream<T> for ChannelStream<T> {
    fn poll_next_delivery(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Delivery<T>>>> {
        if self.done {
            return Poll::Ready(None);
        }
        if let Some(error) = &mut self.error {
            if let Poll::Ready(result) = std::future::Future::poll(Pin::new(error), cx) {
                self.error = None;
                if let Ok(reason) = result {
                    self.done = true;
                    self.core.close_rx();
                    return Poll::Ready(Some(Err(reason)));
                }
            }
        }
        let item = std::task::ready!(self.core.poll_deliver(cx));
        self.done = item.is_none();
        // The sender can publish an abort between the two polls above.
        if self.done {
            if let Some(reason) = self.error.as_mut().and_then(|slot| slot.try_recv().ok()) {
                return Poll::Ready(Some(Err(reason)));
            }
        }
        Poll::Ready(item.map(Ok))
    }

    fn budget_snapshot(&self) -> Option<BudgetSnapshot> {
        Some(self.core.snapshot())
    }
}

pub(crate) fn pair<T: Send + 'static>(
    budget: usize,
    weight: impl Fn(&T) -> usize + Send + Sync + 'static,
) -> (super::Sink<T>, super::ItemChannel<T>) {
    let core = BudgetCore::new(budget);
    let (abort, error) = tokio::sync::oneshot::channel();
    let sink = super::Sink::new(ChannelSink {
        core: core.clone(),
        weight: Box::new(weight),
        staged: None,
    })
    .on_abort(move |reason| { let _ = abort.send(reason); });
    let stream = super::ItemChannel {
        inner: Box::new(ChannelStream { core, error: Some(error), done: false }),
    };
    (sink, stream)
}
