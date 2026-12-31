//! ABI-stable endpoint layouts and vtables via `stabby`.
//!
//! Changing any trait or struct here requires bumping the upper 32-bit version word of `Endpoint::KIND` so mismatched
//! archives fail closed rather than misinterpreting a vtable.

use super::{Accept, ByteRead, ByteStream, ByteWrite, Datagrams, Peer};
use crate::exec::enter_maker_runtime;
use stabby::{
    boxed::Box as SBox,
    dynptr,
    future::StableWaker,
    slice::{Slice, SliceMut},
    string::String as SString,
    sync::Arc as SArc,
};
use std::{
    io,
    net::SocketAddr,
    panic::{catch_unwind, AssertUnwindSafe},
    pin::Pin,
    sync::Arc,
    task::{ready, Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

/// Poll outcome across a `stabby` boundary. `text` is populated only for non-OS errors.
#[stabby::stabby]
pub struct Step {
    pub state: u8,
    pub code: i32,
    pub count: usize,
    pub text: SString,
}
pub const READY: u8 = 0;
pub const PENDING: u8 = 1;
pub const FAILED: u8 = 2;

const KINDS: [io::ErrorKind; 10] = [
    io::ErrorKind::Other,
    io::ErrorKind::WouldBlock,
    io::ErrorKind::ConnectionReset,
    io::ErrorKind::ConnectionAborted,
    io::ErrorKind::BrokenPipe,
    io::ErrorKind::UnexpectedEof,
    io::ErrorKind::TimedOut,
    io::ErrorKind::NotConnected,
    io::ErrorKind::OutOfMemory,
    io::ErrorKind::Interrupted,
];

impl Step {
    pub fn of(result: Poll<io::Result<usize>>) -> Step {
        let step = |state, code, count, text: &str| Step { state, code, count, text: text.into() };
        match result {
            Poll::Ready(Ok(count)) => step(READY, 0, count, ""),
            Poll::Pending => step(PENDING, 0, 0, ""),
            Poll::Ready(Err(e)) => match e.raw_os_error() {
                Some(code) if code > 0 => step(FAILED, code, 0, ""),
                _ => step(
                    FAILED,
                    -(KINDS.iter().position(|k| *k == e.kind()).unwrap_or(0) as i32),
                    0,
                    &e.to_string(),
                ),
            },
        }
    }
    pub fn get(self) -> Poll<io::Result<usize>> {
        match self.state {
            READY => Poll::Ready(Ok(self.count)),
            PENDING => Poll::Pending,
            _ if self.code > 0 => Poll::Ready(Err(io::Error::from_raw_os_error(self.code))),
            _ => Poll::Ready(Err(io::Error::new(
                KINDS.get(self.code.unsigned_abs() as usize).copied().unwrap_or(io::ErrorKind::Other),
                self.text.to_string(),
            ))),
        }
    }
}

pub(crate) fn inside(f: impl FnOnce() -> Poll<io::Result<usize>>) -> Step {
    let _guard = enter_maker_runtime();
    Step::of(catch_unwind(AssertUnwindSafe(f)).unwrap_or_else(|_| {
        Poll::Ready(Err(io::Error::other("the native module that made this endpoint panicked")))
    }))
}

pub(crate) fn polled(waker: &StableWaker, f: impl FnOnce(&mut Context<'_>) -> Poll<io::Result<usize>>) -> Step {
    waker.with_waker(|waker| inside(|| f(&mut Context::from_waker(waker))))
}

#[stabby::stabby]
#[derive(Clone, Copy, Default)]
pub struct Address {
    ip: [u8; 16],
    scope: u32,
    flow: u32,
    port: u16,
    length: u8,
}
impl From<SocketAddr> for Address {
    fn from(address: SocketAddr) -> Self {
        let mut to = Address { port: address.port(), ..Address::default() };
        match address {
            SocketAddr::V4(a) => {
                to.ip[..4].copy_from_slice(&a.ip().octets());
                to.length = 4;
            }
            SocketAddr::V6(a) => {
                to.ip = a.ip().octets();
                (to.scope, to.flow, to.length) = (a.scope_id(), a.flowinfo(), 16);
            }
        }
        to
    }
}
impl Address {
    fn get(&self) -> SocketAddr {
        match self.length {
            4 => ([self.ip[0], self.ip[1], self.ip[2], self.ip[3]], self.port).into(),
            _ => std::net::SocketAddrV6::new(self.ip.into(), self.port, self.flow, self.scope).into(),
        }
    }
}

#[stabby::stabby(no_opt)]
pub struct Who {
    kind: u8,
    known: bool,
    uid: u32,
    pid: i32,
    accepted: [u64; 2],
    address: Address,
    key: [u8; 32],
    text: SString,
}
impl From<Peer> for Who {
    fn from(peer: Peer) -> Self {
        let mut who = Who {
            kind: 0,
            known: false,
            uid: 0,
            pid: 0,
            accepted: [0; 2],
            address: Address::default(),
            key: [0; 32],
            text: SString::new(),
        };
        match peer {
            Peer::Unix { uid, pid, accepted } => {
                (who.uid, who.pid, who.known, who.accepted) =
                    (uid, pid.unwrap_or(0), pid.is_some(), [accepted as u64, (accepted >> 64) as u64]);
            }
            Peer::Pipe { sid } => (who.kind, who.text) = (1, sid.as_str().into()),
            Peer::Stdio => who.kind = 2,
            Peer::Udp { address, key } => {
                (who.kind, who.address, who.known, who.key) = (3, address.into(), key.is_some(), key.unwrap_or_default());
            }
            Peer::Stream { label } => (who.kind, who.text) = (4, label.as_str().into()),
        }
        who
    }
}
impl Who {
    fn get(self) -> Peer {
        match self.kind {
            0 => Peer::Unix {
                uid: self.uid,
                pid: self.known.then_some(self.pid),
                accepted: u128::from(self.accepted[0]) | u128::from(self.accepted[1]) << 64,
            },
            1 => Peer::Pipe { sid: self.text.to_string() },
            2 => Peer::Stdio,
            3 => Peer::Udp { address: self.address.get(), key: self.known.then_some(self.key) },
            _ => Peer::Stream { label: self.text.to_string() },
        }
    }
}

#[stabby::stabby]
pub trait ReadBytes {
    extern "C" fn read<'a>(&'a mut self, waker: StableWaker<'a>, into: SliceMut<'a, u8>) -> Step;
}

#[stabby::stabby]
pub trait WriteBytes {
    extern "C" fn write<'a>(&'a mut self, waker: StableWaker<'a>, from: Slice<'a, u8>) -> Step;
    extern "C" fn flush<'a>(&'a mut self, waker: StableWaker<'a>) -> Step;
    extern "C" fn shutdown<'a>(&'a mut self, waker: StableWaker<'a>) -> Step;
}

#[stabby::stabby]
pub trait Bytes {
    extern "C" fn read<'a>(&'a mut self, waker: StableWaker<'a>, into: SliceMut<'a, u8>) -> Step;
    extern "C" fn write<'a>(&'a mut self, waker: StableWaker<'a>, from: Slice<'a, u8>) -> Step;
    extern "C" fn flush<'a>(&'a mut self, waker: StableWaker<'a>) -> Step;
    extern "C" fn shutdown<'a>(&'a mut self, waker: StableWaker<'a>) -> Step;
    extern "C" fn peer(&mut self) -> Who;
}

#[stabby::stabby]
pub trait Incoming {
    extern "C" fn accept<'a>(&'a mut self, waker: StableWaker<'a>, out: &'a mut stabby::option::Option<GivenBytes>) -> Step;
    extern "C" fn address(&self) -> SString;
}

#[stabby::stabby]
pub trait Packets {
    extern "C" fn send<'a>(&'a self, to: Address, packet: Slice<'a, u8>) -> Step;
    extern "C" fn writable<'a>(&'a self, waker: StableWaker<'a>) -> Step;
    extern "C" fn receive<'a>(&'a self, waker: StableWaker<'a>, into: SliceMut<'a, u8>, from: &'a mut Address) -> Step;
    extern "C" fn local(&self, out: &mut Address) -> Step;
}

pub type GivenRead = dynptr!(SBox<dyn ReadBytes + Send>);
pub type GivenWrite = dynptr!(SBox<dyn WriteBytes + Send>);
pub type GivenBytes = dynptr!(SBox<dyn Bytes + Send>);
pub type GivenIncoming = dynptr!(SBox<dyn Incoming + Send>);
pub type GivenPackets = dynptr!(SArc<dyn Packets + Send + Sync>);

struct Given<T>(T);
struct Home<T>(Option<T>);
impl<T> Drop for Home<T> {
    fn drop(&mut self) {
        let _guard = enter_maker_runtime();
        let _ = catch_unwind(AssertUnwindSafe(|| drop(self.0.take())));
    }
}
impl<T> Home<T> {
    fn get(&mut self) -> &mut T {
        self.0.as_mut().expect("taken only by drop")
    }
}

impl ReadBytes for Given<Home<ByteRead>> {
    extern "C" fn read<'a>(&'a mut self, waker: StableWaker<'a>, mut into: SliceMut<'a, u8>) -> Step {
        polled(&waker, |cx| {
            let mut buffer = ReadBuf::new(&mut into);
            ready!(Pin::new(self.0.get()).poll_read(cx, &mut buffer))?;
            Poll::Ready(Ok(buffer.filled().len()))
        })
    }
}

impl WriteBytes for Given<Home<ByteWrite>> {
    extern "C" fn write<'a>(&'a mut self, waker: StableWaker<'a>, from: Slice<'a, u8>) -> Step {
        polled(&waker, |cx| Pin::new(self.0.get()).poll_write(cx, &from))
    }
    extern "C" fn flush<'a>(&'a mut self, waker: StableWaker<'a>) -> Step {
        polled(&waker, |cx| Pin::new(self.0.get()).poll_flush(cx).map_ok(|()| 0))
    }
    extern "C" fn shutdown<'a>(&'a mut self, waker: StableWaker<'a>) -> Step {
        polled(&waker, |cx| Pin::new(self.0.get()).poll_shutdown(cx).map_ok(|()| 0))
    }
}

impl Bytes for Given<(Home<ByteStream>, Option<Peer>)> {
    extern "C" fn read<'a>(&'a mut self, waker: StableWaker<'a>, mut into: SliceMut<'a, u8>) -> Step {
        polled(&waker, |cx| {
            let mut buffer = ReadBuf::new(&mut into);
            ready!(Pin::new(self.0 .0.get()).poll_read(cx, &mut buffer))?;
            Poll::Ready(Ok(buffer.filled().len()))
        })
    }
    extern "C" fn write<'a>(&'a mut self, waker: StableWaker<'a>, from: Slice<'a, u8>) -> Step {
        polled(&waker, |cx| Pin::new(self.0 .0.get()).poll_write(cx, &from))
    }
    extern "C" fn flush<'a>(&'a mut self, waker: StableWaker<'a>) -> Step {
        polled(&waker, |cx| Pin::new(self.0 .0.get()).poll_flush(cx).map_ok(|()| 0))
    }
    extern "C" fn shutdown<'a>(&'a mut self, waker: StableWaker<'a>) -> Step {
        polled(&waker, |cx| Pin::new(self.0 .0.get()).poll_shutdown(cx).map_ok(|()| 0))
    }
    extern "C" fn peer(&mut self) -> Who {
        self.0 .1.take().unwrap_or(Peer::Stdio).into()
    }
}

impl Incoming for Given<Home<Box<dyn Accept>>> {
    extern "C" fn accept<'a>(&'a mut self, waker: StableWaker<'a>, out: &'a mut stabby::option::Option<GivenBytes>) -> Step {
        polled(&waker, |cx| {
            let (io, peer) = ready!(self.0.get().poll_accept(cx))?;
            *out = stabby::option::Option::Some(stream(io, peer));
            Poll::Ready(Ok(0))
        })
    }
    extern "C" fn address(&self) -> SString {
        self.0 .0.as_ref().map(|accept| accept.address()).unwrap_or_default().as_str().into()
    }
}

impl Packets for Given<Home<Arc<dyn Datagrams>>> {
    extern "C" fn send<'a>(&'a self, to: Address, packet: Slice<'a, u8>) -> Step {
        inside(|| Poll::Ready(self.socket().try_send(to.get(), &packet).map(|()| 0)))
    }
    extern "C" fn writable<'a>(&'a self, waker: StableWaker<'a>) -> Step {
        polled(&waker, |cx| self.socket().poll_writable(cx).map_ok(|()| 0))
    }
    extern "C" fn receive<'a>(&'a self, waker: StableWaker<'a>, mut into: SliceMut<'a, u8>, from: &'a mut Address) -> Step {
        polled(&waker, |cx| {
            let (count, address) = ready!(self.socket().poll_recv(cx, &mut into))?;
            *from = address.into();
            Poll::Ready(Ok(count))
        })
    }
    extern "C" fn local(&self, out: &mut Address) -> Step {
        inside(|| {
            *out = self.socket().local_addr()?.into();
            Poll::Ready(Ok(0))
        })
    }
}
impl Given<Home<Arc<dyn Datagrams>>> {
    fn socket(&self) -> &dyn Datagrams {
        self.0 .0.as_deref().expect("taken only by drop")
    }
}

pub fn read_stream(io: ByteRead) -> GivenRead {
    SBox::new(Given(Home(Some(io)))).into()
}
pub fn write_stream(io: ByteWrite) -> GivenWrite {
    SBox::new(Given(Home(Some(io)))).into()
}
pub fn stream(io: ByteStream, peer: Peer) -> GivenBytes {
    SBox::new(Given((Home(Some(io)), Some(peer)))).into()
}
pub fn listener(accept: Box<dyn Accept>) -> GivenIncoming {
    SBox::new(Given(Home(Some(accept)))).into()
}
pub fn datagrams(socket: Arc<dyn Datagrams>) -> GivenPackets {
    SArc::new(Given(Home(Some(socket)))).into()
}

struct TakenRead(GivenRead);
struct TakenWrite(GivenWrite);
struct Taken<T>(T);

impl AsyncRead for TakenRead {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buffer: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let count = ready!(self.0.read(cx.waker().into(), buffer.initialize_unfilled().into()).get())?;
        buffer.advance(count);
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for TakenWrite {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, from: &[u8]) -> Poll<io::Result<usize>> {
        self.0.write(cx.waker().into(), from.into()).get()
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.flush(cx.waker().into()).get().map_ok(drop)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.shutdown(cx.waker().into()).get().map_ok(drop)
    }
}

impl AsyncRead for Taken<GivenBytes> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buffer: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let count = ready!(self.0.read(cx.waker().into(), buffer.initialize_unfilled().into()).get())?;
        buffer.advance(count);
        Poll::Ready(Ok(()))
    }
}
impl AsyncWrite for Taken<GivenBytes> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, from: &[u8]) -> Poll<io::Result<usize>> {
        self.0.write(cx.waker().into(), from.into()).get()
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.flush(cx.waker().into()).get().map_ok(drop)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.shutdown(cx.waker().into()).get().map_ok(drop)
    }
}
impl Accept for Taken<GivenIncoming> {
    fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>> {
        let mut out = stabby::option::Option::None();
        ready!(self.0.accept(cx.waker().into(), &mut out).get())?;
        let given: Option<GivenBytes> = out.into();
        Poll::Ready(given.map(open_stream).ok_or_else(|| io::Error::other("the listener gave no stream")))
    }
    fn address(&self) -> String {
        self.0.address().to_string()
    }
}
impl std::fmt::Debug for Taken<GivenPackets> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Datagrams of another native module")
    }
}
impl Datagrams for Taken<GivenPackets> {
    fn try_send(&self, to: SocketAddr, packet: &[u8]) -> io::Result<()> {
        now(self.0.send(to.into(), packet.into()))
    }
    fn poll_writable(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.writable(cx.waker().into()).get().map_ok(drop)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffer: &mut [u8]) -> Poll<io::Result<(usize, SocketAddr)>> {
        let mut from = Address::default();
        let length = buffer.len();
        let count = ready!(self.0.receive(cx.waker().into(), buffer.into(), &mut from).get())?;
        Poll::Ready(Ok((count.min(length), from.get())))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        let mut out = Address::default();
        now(self.0.local(&mut out))?;
        Ok(out.get())
    }
}
fn now(step: Step) -> io::Result<()> {
    match step.get() {
        Poll::Ready(result) => result.map(drop),
        Poll::Pending => Err(io::ErrorKind::WouldBlock.into()),
    }
}

pub fn open_read(given: GivenRead) -> ByteRead {
    Box::new(TakenRead(given))
}
pub fn open_write(given: GivenWrite) -> ByteWrite {
    Box::new(TakenWrite(given))
}
pub fn open_stream(mut given: GivenBytes) -> (ByteStream, Peer) {
    let peer = given.peer().get();
    (Box::new(Taken(given)), peer)
}
pub fn open_listener(given: GivenIncoming) -> Box<dyn Accept> {
    Box::new(Taken(given))
}
pub fn open_datagrams(given: GivenPackets) -> Arc<dyn Datagrams> {
    Arc::new(Taken(given))
}

/// A kind of two-word `stabby` fat pointer stored in `lithrt_handoff_*` or `lithrt_bridge_*`.
///
/// # Safety
/// `KIND` uniquely identifies `Form`'s exact `stabby` layout and vtable version.
pub unsafe trait Endpoint {
    type Form;
    const KIND: u64;
}
pub enum Stream {}
pub enum Listener {}
pub enum Socket {}
pub enum ReadStream {}
pub enum WriteStream {}
// SAFETY: each `KIND` is unique and pairs its upper-32-bit version word with a single `stabby` `dynptr!` type.
unsafe impl Endpoint for Stream {
    type Form = GivenBytes;
    const KIND: u64 = 1 << 32 | 1;
}
// SAFETY: as above.
unsafe impl Endpoint for Listener {
    type Form = GivenIncoming;
    const KIND: u64 = 1 << 32 | 2;
}
// SAFETY: as above.
unsafe impl Endpoint for Socket {
    type Form = GivenPackets;
    const KIND: u64 = 1 << 32 | 3;
}
// SAFETY: as above.
unsafe impl Endpoint for ReadStream {
    type Form = GivenRead;
    const KIND: u64 = 1 << 32 | 4;
}
// SAFETY: as above.
unsafe impl Endpoint for WriteStream {
    type Form = GivenWrite;
    const KIND: u64 = 1 << 32 | 5;
}

pub fn put<E: Endpoint>(endpoint: E::Form) -> u32 {
    const { assert!(size_of::<E::Form>() == size_of::<[usize; 2]>()) };
    let endpoint = std::mem::ManuallyDrop::new(endpoint);
    // SAFETY: `E::Form` is asserted to be two pointer-sized words (`stabby` `dynptr!`), and `ManuallyDrop` transfers ownership.
    let [data, table] = unsafe { std::mem::transmute_copy::<_, [usize; 2]>(&endpoint) };
    // SAFETY: `lithrt_handoff_put` stores the two words verbatim until `lithrt_handoff_take` removes them once.
    unsafe { lith_abi::lithrt_handoff_put(E::KIND, data, table) }
}

pub fn take<E: Endpoint>(id: u32) -> Option<E::Form> {
    const { assert!(size_of::<E::Form>() == size_of::<[usize; 2]>()) };
    let mut words = [0u64; 2];
    // SAFETY: `words` points to two writable `u64` slots.
    if !unsafe { lith_abi::lithrt_handoff_take(id, E::KIND, words.as_mut_ptr()) } {
        return None;
    }
    let words = words.map(|word| word as usize);
    // SAFETY: `lithrt_handoff_take` matched `E::KIND` and removed the entry once, returning the `stabby` fat pointer stored by `put::<E>`.
    Some(unsafe { std::mem::transmute_copy::<[usize; 2], E::Form>(&words) })
}

pub fn set_bridge<E: Endpoint>(bridge: E::Form) -> bool
where
    E::Form: Clone,
{
    const { assert!(size_of::<E::Form>() == size_of::<[usize; 2]>()) };
    let copy = std::mem::ManuallyDrop::new(bridge);
    // SAFETY: `E::Form` is a two-word `stabby` `SArc` fat pointer leaked intentionally for the life of the process if accepted.
    let [data, table] = unsafe { std::mem::transmute_copy::<_, [usize; 2]>(&copy) };
    // SAFETY: `lithrt_bridge_set` keeps the first registration for `E::KIND` for the lifetime of the process.
    let won = unsafe { lith_abi::lithrt_bridge_set(E::KIND, data, table) };
    if !won {
        // SAFETY: the runtime already had a bridge for `E::KIND`, so reclaim our `SArc` clone.
        drop(unsafe { std::mem::transmute_copy::<[usize; 2], E::Form>(&[data, table]) });
    }
    won
}

pub fn get_bridge<E: Endpoint>() -> Option<E::Form>
where
    E::Form: Clone,
{
    const { assert!(size_of::<E::Form>() == size_of::<[usize; 2]>()) };
    let mut words = [0u64; 2];
    // SAFETY: `words` points to two writable `u64` slots.
    if !unsafe { lith_abi::lithrt_bridge_get(E::KIND, words.as_mut_ptr()) } {
        return None;
    }
    let words = words.map(|word| word as usize);
    // SAFETY: `words` is the leaked `'static` `SArc` fat pointer registered by `set_bridge::<E>`; borrowing via `ManuallyDrop` and cloning increments its refcount without consuming the table's copy.
    let borrowed = unsafe { std::mem::ManuallyDrop::new(std::mem::transmute_copy::<[usize; 2], E::Form>(&words)) };
    Some((*borrowed).clone())
}
