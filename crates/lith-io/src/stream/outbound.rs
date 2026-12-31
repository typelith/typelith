//! A request moves the endpoint to its worker and returns it through a generational
//! ONCE port. No task, mailbox, or lock is needed while the endpoint is idle.
use super::{from_io, AbortHook, Delivery, Reader, Result, Sink, Stream, Writer, NATIVE_BUDGET};
use lith_core::kernel::{
    owned_port, Any, Bytes, BytesArg, Error, Function, Immediate, Managed, Opaque, OwnedBytes, Pinned,
    Scope, ValueCodec,
};
use std::{
    cell::{Cell, RefCell},
    future::{poll_fn, Future},
    panic::{catch_unwind, AssertUnwindSafe},
    pin::Pin,
    rc::Rc,
    task::Poll,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

enum Request<'a, 'h> {
    Pull(&'a Managed<'h, Any>),
    Write(&'a Managed<'h, Any>),
    Close,
}
enum Event {
    Item(Box<dyn Deliver>),
    Chunk(Vec<u8>),
    Filled(OwnedBytes, usize),
    End,
    Ack,
    Closed,
}
trait Deliver: Send {
    fn encode<'h>(self: Box<Self>, scope: &Scope<'h>) -> Result<Managed<'h, Any>>;
}
impl<T: ValueCodec + Send> Deliver for Delivery<T> {
    fn encode<'h>(self: Box<Self>, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        let (item, ack) = (*self).into_parts();
        let encoded = item.encode(scope);
        // LithFormal.Stream.release: release in-flight bytes only after isolate adoption.
        drop(ack);
        encoded
    }
}

fn panic_error() -> Error {
    Error::Message("Rust panic at stream boundary".into())
}

// Status numbers are shared with std/native-io.ts. Encode on the isolate only.
fn encode<'h>(scope: &Scope<'h>, event: Event) -> Result<(u32, Managed<'h, Any>, usize)> {
    Ok(match event {
        Event::Item(value) => (0, value.encode(scope)?, 0),
        Event::Chunk(bytes) => (0, Bytes::from_vec(scope, bytes)?.erase(), 0),
        Event::Filled(storage, n) => (0, Bytes::from_owned(scope, storage)?.erase(), n),
        Event::End => (1, scope.immediate(Immediate::Undefined), 0),
        Event::Ack | Event::Closed => (3, scope.immediate(Immediate::Undefined), 0),
    })
}

trait Endpoint {
    fn start(self: Rc<Self>, scope: &mut Scope<'_>, request: Request<'_, '_>, callback: Pinned<Any>) -> Result<()>;
    fn cancel(&self, scope: &Scope<'_>, reason: Option<&Managed<'_, Any>>) -> Result<bool>;
    fn take_handoff(&self) -> u32;
}

#[derive(Clone)]
pub struct StreamKernel(Rc<dyn Endpoint>);
impl StreamKernel {
    pub fn pull(&self, scope: &mut Scope<'_>, view: &Managed<'_, Any>, callback: &Managed<'_, Any>) -> Result<()> {
        self.0.clone().start(scope, Request::Pull(view), callback.pin()?)
    }
    pub fn write(&self, scope: &mut Scope<'_>, chunk: &Managed<'_, Any>, callback: &Managed<'_, Any>) -> Result<()> {
        self.0.clone().start(scope, Request::Write(chunk), callback.pin()?)
    }
    pub fn close(&self, scope: &mut Scope<'_>, callback: &Managed<'_, Any>) -> Result<()> {
        self.0.clone().start(scope, Request::Close, callback.pin()?)
    }
    pub fn cancel(&self, scope: &Scope<'_>, reason: Option<&Managed<'_, Any>>) -> Result<bool> {
        self.0.cancel(scope, reason)
    }
    /// Extracts an idle, undisturbed byte `Reader` or `Writer` into `lithrt_handoff_put` for direct Rust-to-Rust piping.
    /// Returns `0` when the stream is busy, finished, or is an item stream rather than a byte endpoint.
    pub fn take_handoff(&self) -> u32 {
        self.0.take_handoff()
    }
}

/// Pumps a native `Reader` handoff directly into a native `Writer` handoff on Tokio without crossing TypeScript.
pub async fn pipe_handoff(read_id: u32, write_id: u32, close_dest: bool) -> std::io::Result<u64> {
    let mut reader = lith_core::handoff::take_read(read_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing native readable handoff"))?;
    let mut writer = lith_core::handoff::take_write(write_id)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing native writable handoff"))?;
    let copied = tokio::io::copy(&mut reader, &mut writer).await?;
    writer.flush().await?;
    if close_dest {
        writer.shutdown().await?;
    }
    Ok(copied)
}

type Job<V> = Pin<Box<dyn Future<Output = (V, Result<Event>)> + Send>>;
type Prepare<V> = fn(&mut Scope<'_>, Request<'_, '_>) -> Result<Work<V>>;
type HandoffFn<V> = Option<fn(V) -> u32>;
struct Work<V> {
    run: Box<dyn FnOnce(V) -> Job<V>>,
    // Only byte writes can span multiple reservations.
    more: Option<Box<dyn FnOnce(&Scope<'_>) -> Result<Work<V>>>>,
}
impl<V> Work<V> {
    fn new<F: Future<Output = (V, Result<Event>)> + Send + 'static>(run: impl FnOnce(V) -> F + 'static) -> Self {
        Self { run: Box::new(move |value| Box::pin(run(value))), more: None }
    }
}

type Reply<V> = Result<(V, Result<Event>)>;
type Cancel = Box<dyn FnOnce(Option<&Scope<'_>>) -> Result<()>>;
struct Driver<V: Send + 'static> {
    idle: RefCell<Option<V>>,
    pending: RefCell<Option<Cancel>>,
    hook: RefCell<Option<AbortHook>>,
    done: Cell<bool>,
    prepare: Prepare<V>,
    handoff: HandoffFn<V>,
}
impl<V: Send + 'static> Driver<V> {
    // LithFormal.Stream.finish_once / terminal: at most one terminal release.
    fn finish_once(&self, scope: Option<&Scope<'_>>, reason: Option<Error>) -> Result<bool> {
        if self.done.replace(true) {
            return Ok(false);
        }
        // Publish abort before releasing the last sender, otherwise a racing
        // receiver could observe ordinary EOF and miss its terminal error.
        let reached = if let (Some(hook), Some(reason)) = (self.hook.take(), reason) {
            catch_unwind(AssertUnwindSafe(|| hook(reason))).map(|()| true).map_err(|_| panic_error())
        } else {
            Ok(false)
        };
        if let Some(cancel) = self.pending.take() {
            cancel(scope)?;
        }
        drop(self.idle.take());
        reached
    }

    fn launch(self: &Rc<Self>, scope: &Scope<'_>, work: Work<V>, callback: &Pinned<Any>) -> Result<()> {
        let owner = Rc::downgrade(self);
        let mut more = work.more;
        let callback = callback.clone();
        let port = owned_port(scope, true, move |scope, reply: Result<Reply<V>>, _| {
            let Some(driver) = owner.upgrade() else { return Ok(()) };
            if driver.done.get() { return Ok(()) }
            driver.pending.take();
            let mut event = reply.flatten().and_then(|(value, result)| {
                driver.idle.replace(Some(value));
                result
            });
            if let (Ok(Event::Ack), Some(next)) = (&event, more.take()) {
                match next(scope).and_then(|work| driver.launch(scope, work, &callback)) {
                    Ok(()) => return Ok(()),
                    Err(e) => event = Err(e),
                }
            }
            let last = matches!(event, Ok(Event::End | Event::Closed | Event::Filled(_, 0)));
            let answer = event.and_then(|e| catch_unwind(AssertUnwindSafe(|| encode(scope, e))).unwrap_or_else(|_| Err(panic_error())));
            if last || answer.is_err() {
                driver.finish_once(Some(scope), None)?;
            }
            let (status, value, count) = match answer {
                Ok(answer) => answer,
                Err(e) => (2, e.into_value(scope)?, 0),
            };
            let args = [f64::from(status).encode(scope)?, value, (count as f64).encode(scope)?];
            scope.invoke_value(&callback.get(scope)?, &args)?;
            Ok(())
        })?;
        let value = self.idle.take().expect("one outstanding stream operation");
        let mut job = (work.run)(value);
        let sender = port.clone();
        let task = lith_core::exec::spawn_abortable(async move {
            let reply = poll_fn(|cx| match catch_unwind(AssertUnwindSafe(|| job.as_mut().poll(cx))) {
                Ok(poll) => poll.map(Ok),
                Err(_) => Poll::Ready(Err(panic_error())),
            }).await;
            drop(job);
            let _ = sender.post_owned(reply);
        });
        self.pending.replace(Some(Box::new(move |scope| {
            task.abort();
            match scope {
                Some(scope) => port.close(scope),
                None => { port.cancel(); Ok(()) }
            }
        })));
        Ok(())
    }
}
impl<V: Send + 'static> Drop for Driver<V> {
    fn drop(&mut self) { let _ = self.finish_once(None, None); }
}
impl<V: Send + 'static> Endpoint for Driver<V> {
    // LithFormal.Stream.late_rejected: post-terminal pull/write is rejected.
    fn start(self: Rc<Self>, scope: &mut Scope<'_>, request: Request<'_, '_>, callback: Pinned<Any>) -> Result<()> {
        if self.done.get() || self.idle.borrow().is_none() {
            return Err(Error::Message("native stream busy or finished".into()));
        }
        let work = catch_unwind(AssertUnwindSafe(|| (self.prepare)(scope, request))).unwrap_or_else(|_| Err(panic_error()))?;
        if let Err(error) = self.launch(scope, work, &callback) {
            self.finish_once(Some(scope), None)?;
            return Err(error);
        }
        Ok(())
    }
    fn cancel(&self, scope: &Scope<'_>, reason: Option<&Managed<'_, Any>>) -> Result<bool> {
        let reason = reason.map(|r| r.pin()?.into_send().map(Error::Exception)).transpose()?;
        self.finish_once(Some(scope), reason)
    }
    fn take_handoff(&self) -> u32 {
        let Some(put) = self.handoff else {
            return 0;
        };
        if self.done.get() || self.pending.borrow().is_some() {
            return 0;
        }
        let Some(value) = self.idle.take() else {
            return 0;
        };
        self.done.set(true);
        drop(self.hook.take());
        put(value)
    }
}

/// The operations of a stream as one function, for TS (`packages/std/src/fs/native-io.ts` shares the operation numbers):
/// `0` = pull, `1` = write, `2` = close, `3` = abort(reason), `4` = cancel, `5` = take_handoff -> u32.
struct Operation(f64, Option<Pinned<Any>>, Option<Pinned<Any>>);
impl lith_core::kernel::Arguments for Operation {
    fn encode<'h>(self, _: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> {
        Err(Error::Integration("only TS calls it"))
    }
    fn decode(values: Vec<Managed<'_, Any>>) -> Result<Self> {
        let mut values = values.into_iter();
        let number = values.next().ok_or_else(wrong_kind)?;
        let mut pinned = || values.next().map(|value| value.pin()).transpose();
        Ok(Self(<f64 as ValueCodec>::decode(number)?, pinned()?, pinned()?))
    }
}

enum OpResult {
    Flag(bool),
    Handoff(u32),
}
impl ValueCodec for OpResult {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        match self {
            Self::Flag(v) => v.encode(scope),
            Self::Handoff(id) => f64::from(id).encode(scope),
        }
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("only Rust returns it"))
    }
}

impl StreamKernel {
    fn function<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        let call = move |scope: &mut Scope<'_>, Operation(number, value, callback): Operation| {
            let op = number as u32;
            if op == 5 {
                return Ok(OpResult::Handoff(self.take_handoff()));
            }
            let value = value.ok_or_else(wrong_kind)?.get(scope)?;
            let callback = callback.map(|callback| callback.get(scope)).transpose()?;
            let flag = match (op, callback) {
                (0, Some(callback)) => self.pull(scope, &value, &callback).map(|()| true),
                (1, Some(callback)) => self.write(scope, &value, &callback).map(|()| true),
                (2, Some(callback)) => self.close(scope, &callback).map(|()| true),
                (3, None) => self.cancel(scope, Some(&value)),
                (4, None) => self.cancel(scope, None),
                _ => Err(wrong_kind()),
            }?;
            Ok(OpResult::Flag(flag))
        };
        Ok(Function::<Operation, OpResult>::new_scoped(scope, call)?.erase())
    }
}

fn expose<'h, V: Send + 'static>(
    scope: &Scope<'h>,
    value: V,
    hook: Option<AbortHook>,
    handoff: HandoffFn<V>,
    prepare: Prepare<V>,
) -> Result<Managed<'h, Any>> {
    let kernel = StreamKernel(Rc::new(Driver {
        idle: RefCell::new(Some(value)),
        pending: RefCell::default(),
        hook: RefCell::new(hook),
        done: Cell::new(false),
        prepare,
        handoff,
    }));
    if !super::BESIDE_RUNTIME {
        return kernel.function(scope);
    }
    Ok(Opaque::new(scope, kernel)?.erase())
}
fn wrong_kind() -> Error {
    Error::Type { expected: "a matching native stream", actual: "another stream kind".into() }
}

pub(crate) fn stream<'h, T: ValueCodec + Send>(scope: &Scope<'h>, stream: Stream<T>) -> Result<Managed<'h, Any>> {
    expose(scope, stream, None, None, |_, request| {
        let Request::Pull(view) = request else { return Err(wrong_kind()) };
        if !matches!(view.immediate()?, Some(Immediate::Undefined)) { return Err(wrong_kind()) }
        Ok(Work::new(|mut stream: Stream<T>| async move {
            let result = match poll_fn(|cx| Pin::new(&mut stream).poll_next_delivery(cx)).await {
                Some(value) => value.map(|v| Event::Item(Box::new(v))),
                None => Ok(Event::End),
            };
            (stream, result)
        }))
    })
}

pub(crate) fn reader<'h>(scope: &Scope<'h>, reader: Reader) -> Result<Managed<'h, Any>> {
    expose(scope, reader, None, Some(lith_core::handoff::put_read), |scope, request| {
        let Request::Pull(view) = request else { return Err(wrong_kind()) };
        let byob = if matches!(view.immediate()?, Some(Immediate::Undefined)) {
            None
        } else {
            let arg = BytesArg::decode(view.clone())?;
            if arg.is_empty() { return Err(wrong_kind()) }
            Some(arg.take_storage(scope)?)
        };
        Ok(Work::new(move |mut reader: Reader| {
            // Allocate where the returned buffer will be adopted and freed. A
            // short network frame must not dirty the rest of the read window
            // or strand a succession of large allocations in worker arenas.
            let mut data = if byob.is_none() { Vec::with_capacity(reader.chunk) } else { Vec::new() };
            async move {
                let result = if let Some((mut storage, offset, length)) = byob {
                    let window = &mut storage.as_mut_slice()[offset..offset + length.min(NATIVE_BUDGET)];
                    reader.read(window).await.map(|n| Event::Filled(storage, n))
                } else {
                    reader.read_buf(&mut data).await.map(|n| {
                        if n == 0 { Event::End } else { Event::Chunk(data) }
                    })
                };
                (reader, result.map_err(from_io))
            }
        }))
    })
}

pub(crate) fn sink<'h, T: ValueCodec + Send>(scope: &Scope<'h>, mut sink: Sink<T>) -> Result<Managed<'h, Any>> {
    let hook = sink.abort.take();
    expose(scope, sink, hook, None, |_, request| {
        let item = match request {
            Request::Write(value) => Some(T::decode(value.clone())?),
            Request::Close => None,
            _ => return Err(wrong_kind()),
        };
        Ok(Work::new(move |mut sink: Sink<T>| async move {
            let result = if let Some(item) = item {
                match poll_fn(|cx| sink.inner.as_mut().poll_ready(cx)).await
                    .and_then(|()| sink.inner.as_mut().start_send(item))
                {
                    Ok(()) => poll_fn(|cx| sink.inner.as_mut().poll_flush(cx)).await.map(|()| Event::Ack),
                    Err(e) => Err(e),
                }
            } else {
                poll_fn(|cx| sink.inner.as_mut().poll_close(cx)).await.map(|()| Event::Closed)
            };
            (sink, result)
        }))
    })
}

/// One window of a write; `last` is the final one, after which the write settles.
pub(super) async fn send(writer: &mut (impl tokio::io::AsyncWrite + Unpin), data: &[u8], last: bool) -> std::io::Result<()> {
    writer.write_all(data).await?;
    // TLS accepts plaintext the socket has no room for, and only a later write or flush sends it.
    if last { writer.flush().await?; }
    Ok(())
}

fn window(len: usize) -> usize { len.min(NATIVE_BUDGET) }

fn write_window(scope: &Scope<'_>, bytes: Pinned<Bytes>, offset: usize, len: usize) -> Result<Work<Writer>> {
    let n = window(len);
    let mut data = vec![0; n];
    bytes.get(scope)?.read(offset, &mut data)?;
    let mut work = Work::new(move |mut writer: Writer| async move {
        let result = send(&mut writer, &data, n == len).await.map_err(from_io).map(|()| Event::Ack);
        (writer, result)
    });
    if n < len {
        work.more = Some(Box::new(move |scope| write_window(scope, bytes, offset + n, len - n)));
    }
    Ok(work)
}
pub(crate) fn writer<'h>(scope: &Scope<'h>, mut writer: Writer) -> Result<Managed<'h, Any>> {
    let hook = writer.abort.take();
    expose(scope, writer, hook, Some(lith_core::handoff::put_write), |scope, request| match request {
        Request::Write(value) => {
            let arg = BytesArg::decode(value.clone())?;
            let (bytes, offset, len) = arg.parts();
            write_window(scope, bytes.pin()?, offset, len)
        }
        Request::Close => Ok(Work::new(|mut writer: Writer| async move {
            let result = writer.shutdown().await.map_err(from_io).map(|()| Event::Closed);
            (writer, result)
        })),
        _ => Err(wrong_kind()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_core::Stream as _;
    use futures_sink::Sink as _;
    use std::task::{Context, Waker};

    #[test]
    fn full_channel_backpressures_and_preserves_abort() {
        let mut cx = Context::from_waker(Waker::noop());
        for abort in [false, true] {
            let (mut sink, mut items) = super::super::channel(std::mem::size_of::<i32>());
            assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
            Pin::new(&mut sink).start_send(42).unwrap();
            assert!(Pin::new(&mut sink).poll_ready(&mut cx).is_pending());
            if abort {
                sink.abort.take().unwrap()(Error::Cancelled);
                assert!(matches!(Pin::new(&mut items).poll_next(&mut cx), Poll::Ready(Some(Err(Error::Cancelled)))));
            } else {
                assert!(matches!(Pin::new(&mut items).poll_next(&mut cx), Poll::Ready(Some(Ok(42)))));
                assert!(matches!(Pin::new(&mut sink).poll_ready(&mut cx), Poll::Ready(Ok(()))));
            }
            drop(sink);
            assert!(matches!(Pin::new(&mut items).poll_next(&mut cx), Poll::Ready(None)));
        }
    }

    #[test]
    fn close_cancel_and_drop_share_one_terminal_transition() {
        use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
        for cancelled in [false, true] {
            let hits = Arc::new(AtomicUsize::new(0));
            let count = hits.clone();
            let value = Arc::new(());
            let stops = Rc::new(Cell::new(0));
            let stopped = stops.clone();
            let driver = Driver {
                idle: RefCell::new(Some(value.clone())),
                pending: RefCell::new(Some(Box::new(move |_| {
                    stopped.set(stopped.get() + 1);
                    Ok(())
                }))),
                hook: RefCell::new(Some(Box::new(move |_| { count.fetch_add(1, Ordering::Relaxed); }))),
                done: Cell::new(false),
                prepare: |_, _| Err(wrong_kind()),
                handoff: None,
            };
            assert_eq!(driver.finish_once(None, cancelled.then_some(Error::Cancelled)).unwrap(), cancelled);
            assert!(!driver.finish_once(None, Some(Error::Cancelled)).unwrap());
            assert_eq!(Arc::strong_count(&value), 1);
            drop(driver);
            assert_eq!(stops.get(), 1);
            assert_eq!(hits.load(Ordering::Relaxed), usize::from(cancelled));
        }
    }

    #[tokio::test]
    async fn take_handoff_extracts_reader_and_writer_for_direct_pipe() {
        let (a, mut b) = tokio::io::duplex(256);
        let (ar, aw) = tokio::io::split(a);
        let r_driver = Driver {
            idle: RefCell::new(Some(Reader::new(ar))),
            pending: RefCell::default(),
            hook: RefCell::new(None),
            done: Cell::new(false),
            prepare: |_, _| Err(wrong_kind()),
            handoff: Some(lith_core::handoff::put_read),
        };
        let w_driver = Driver {
            idle: RefCell::new(Some(Writer::new(aw))),
            pending: RefCell::default(),
            hook: RefCell::new(None),
            done: Cell::new(false),
            prepare: |_, _| Err(wrong_kind()),
            handoff: Some(lith_core::handoff::put_write),
        };
        let rid = r_driver.take_handoff();
        let wid = w_driver.take_handoff();
        assert_ne!(rid, 0);
        assert_ne!(wid, 0);
        assert_eq!(r_driver.take_handoff(), 0);
        assert_eq!(w_driver.take_handoff(), 0);

        let echo = tokio::spawn(async move {
            let mut buf = [0u8; 6];
            b.read_exact(&mut buf).await.unwrap();
            assert_eq!(&buf, b"stream");
        });
        let source_id = lith_core::handoff::put_read(std::io::Cursor::new(b"stream".to_vec()));
        let copied = pipe_handoff(source_id, wid, true).await.unwrap();
        assert_eq!(copied, 6);
        lith_core::handoff::Handoff::from_raw(rid).revoke();
        echo.await.unwrap();
    }
}
