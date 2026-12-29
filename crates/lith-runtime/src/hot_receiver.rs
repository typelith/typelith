//! Dev executor. The receiver thread never enters the isolate or executes code.
use lith_abi::{IdleContext, HOT_RESTART_ISOLATES, MAIN_ISOLATE_ONLY};
use lith_core::jit_exec::{self, CodeArena, CodeBatch};
use std::{io,
    sync::{OnceLock, mpsc::{self, SyncSender}}};

/// Address space reserved once per dev process at handshake (512 MiB; only committed pages take RAM).
const ARENA_BYTES: usize = 512 * 1024 * 1024;

struct Request {
    batch: CodeBatch,
    main_only: bool,
    ack: SyncSender<u64>,
}
#[cfg_attr(target_os = "linux", link_section = ".data.lith_hot_pending")]
static PENDING: OnceLock<crossbeam_queue::ArrayQueue<Request>> = OnceLock::new();
fn pending_queue() -> &'static crossbeam_queue::ArrayQueue<Request> {
    PENDING.get_or_init(|| crossbeam_queue::ArrayQueue::new(1))
}
#[cfg_attr(target_os = "linux", link_section = ".data.lith_hot_started")]
static STARTED: OnceLock<()> = OnceLock::new();

fn invalid() -> io::Error { io::Error::new(io::ErrorKind::InvalidData, "invalid hot transfer") }

fn publish(batch: CodeBatch, main_only: bool, ctx: IdleContext) -> io::Result<u64> {
    if !main_only && (ctx.isolates)() != 1 { return Ok(HOT_RESTART_ISOLATES); }
    let (tx, rx) = mpsc::sync_channel(1);
    pending_queue().push(Request { batch, main_only, ack: tx }).map_err(|_| invalid())?;
    (ctx.wake)();
    loop {
        match rx.recv_timeout(std::time::Duration::from_millis(20)) {
            Ok(status) => return Ok(status),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !main_only && (ctx.isolates)() != 1 && pending_queue().pop().is_some() {
                    return Ok(HOT_RESTART_ISOLATES);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(invalid()),
        }
    }
}

/// # Safety
/// Generated dev main registered its immutable symbol table, and the driver
/// supplied authenticated code for the current program.
#[no_mangle]
pub unsafe extern "C" fn lith_hot_idle(table: *const u8, ctx: &IdleContext) {
    let ctx = *ctx;
    STARTED.get_or_init(|| {
        // SAFETY: generated main registered a process-lifetime table.
        unsafe { dev::start(table, ctx); }
    });
    let request = pending_queue().pop();
    if let Some(Request { batch, main_only, ack }) = request {
        let status = if main_only || (ctx.isolates)() == 1 {
            // SAFETY: the authenticated channel and idle hook establish apply's contract.
            // Published slots and data may address any prior generation for the
            // rest of this process: the arena is never unmapped.
            // Do not hold an isolate reference across user code. Both registration
            // and the initializer execute synchronously in this idle callback.
            unsafe {
                let iso = crate::isolate::current();
                (*iso).units.registering_private_images(main_only);
                let result = batch.apply(iso.cast());
                (*iso).units.registering_private_images(false);
                result
            }
        } else { HOT_RESTART_ISOLATES };
        if status == lith_abi::HOT_APPLIED { lith_core::hot_hook::applied(); }
        let _ = ack.send(status);
    }
}

mod dev {
    use super::*;
    use lith_core::{dev_cbor::Value as V, dev_transport::{Endpoint, Transport}, jit_exec::Segment};
    use std::time::{Duration, Instant};
    use V::{Array, Bytes, Map, Null, Text, Uint};

    const CHUNK: usize = 262144;
    /// How long a program on the driver's own machine outlives it: `lith watch` stops its program itself unless it was killed.
    const LOCAL_PATIENCE: Duration = Duration::from_secs(60);
    fn text(s: &'static str) -> V<'static> { Text(s.into()) }
    fn frame<'a>(kind: &'static str, fields: impl IntoIterator<Item = (&'static str, V<'a>)>) -> io::Result<Vec<u8>> {
        let mut items = vec![("version".into(), Uint(1)), ("type".into(), text(kind))];
        if kind.starts_with("dev.hot") { items.push(("hotVersion".into(), Uint(1))); }
        items.extend(fields.into_iter().map(|(k, v)| (k.into(), v)));
        Map(items).encode().map_err(|_| invalid())
    }

    fn field<'a>(v: &'a V<'_>, key: &str) -> io::Result<&'a V<'a>> {
        let Map(fields) = v else { return Err(invalid()); };
        fields.iter().find(|(k, _)| k == key).map(|(_, v)| v).ok_or_else(invalid)
    }
    fn number(v: &V<'_>, key: &str) -> io::Result<u64> {
        let Uint(n) = field(v, key)? else { return Err(invalid()); };
        Ok(*n)
    }
    fn word(n: u64) -> io::Result<usize> { n.try_into().map_err(|_| invalid()) }

    fn stream(id: u64, event: &'static str, extra: impl IntoIterator<Item = (&'static str, V<'static>)>) -> io::Result<Vec<u8>> {
        frame("dev.stream", [("id", Uint(id)), ("kind", text("codeArena")),
            ("event", text(event)), ("owner", Null)].into_iter().chain(extra))
    }

    fn chunk(t: &mut Transport, id: u64, offset: u64, dst: &mut [u8]) -> io::Result<()> {
        // Deterministic key order starts with id, data. A bstr length and a
        // uint have identical argument encoding. Change only the major type,
        // leaving a hole for the payload between the two pieces of metadata.
        let size = Uint(dst.len() as u64);
        let mut body = stream(id, "chunk", [("data", size), ("offset", Uint(offset))])?;
        let start = 1 + b"\x62id".len() + Uint(id).encode().map_err(|_| invalid())?.len() + b"\x64data".len();
        body[start] |= 2 << 5;
        let end = start + Uint(dst.len() as u64).encode().map_err(|_| invalid())?.len();
        t.receive_into(&body[..end], dst, &body[end..])
    }

    fn next(arena: &CodeArena) -> V<'static> {
        Uint((arena.address() + arena.len() - arena.remaining()) as u64)
    }

    fn session(mut t: Transport, arena: &mut CodeArena, symbols: &[(Vec<u8>, usize)],
        epoch: &mut u64, mut submit: impl FnMut(CodeBatch, bool) -> io::Result<u64>) -> io::Result<()> {
        t.send(&frame("dev.hello", [("role", text("hot")), ("hotEpoch", Uint(*epoch))])?)?;
        if t.receive()? != Some(frame("dev.ready", [])?) { return Err(invalid()); }
        let page = jit_exec::page_size()?;
        let rows = symbols.iter().map(|(name, addr)| Array(vec![Bytes(name.as_slice().into()), Uint(*addr as u64)]));
        t.send(&frame("dev.hotArena", [("page", Uint(page as u64)), ("base", Uint(arena.address() as u64)),
            ("size", Uint(arena.len() as u64)), ("next", next(arena)), ("symbols", Array(rows.collect()))])?)?;
        let mut running = false;
        let mut previous = None;
        loop {
            let raw = t.receive()?.ok_or_else(invalid)?;
            if raw == frame("dev.close", [])? {
                return if t.receive()?.is_none() { Ok(()) } else { Err(invalid()) };
            }
            if !running && raw == frame("dev.run", [])? { running = true; continue; }
            let begin = V::decode(&raw).map_err(|_| invalid())?;
            let id = number(&begin, "id")?;
            let flags = number(&begin, "flags")?;
            if field(&begin, "type")? != &text("dev.hotBegin") || number(&begin, "version")? != 1 ||
                number(&begin, "hotVersion")? != 1 || number(&begin, "hotEpoch")? != *epoch ||
                previous.is_some_and(|last| id <= last) || flags & !MAIN_ISOLATE_ONLY != 0 {
                return Err(invalid());
            }
            previous = Some(id);
            let entry = word(number(&begin, "entry")?)?;
            let Array(rows) = field(&begin, "segments")? else { return Err(invalid()); };
            if rows.len() > (arena.remaining() / page * 2).max(16) { return Err(invalid()); }
            // Exactly one descriptor per row. A growing Vec emits a shared
            // RawVec<Segment> grow routine even into release links.
            let mut layout = vec![Segment { address: 0, size: 0, protection: 0, bytes: 0 }; rows.len()];
            for (slot, row) in layout.iter_mut().zip(rows) {
                let Array(values) = row else { return Err(invalid()); };
                let [Uint(address), Uint(size), Uint(prot), Uint(bytes)] = values.as_slice() else { return Err(invalid()); };
                *slot = Segment { address: word(*address)?, size: word(*size)?,
                    protection: (*prot).try_into().map_err(|_| invalid())?, bytes: word(*bytes)? };
            }
            let mut offset = 0;
            let batch = arena.receive(&layout, entry, |range| {
                if let Some(range) = range {
                    for dst in range.chunks_mut(CHUNK) {
                        chunk(&mut t, id, offset, dst)?;
                        offset += dst.len() as u64;
                    }
                } else if t.receive()? != Some(stream(id, "finished", [("bytes", Uint(offset))])?) {
                    return Err(invalid());
                }
                Ok(())
            })?;
            let new_epoch = epoch.checked_add(1).ok_or_else(invalid)?;
            let status = submit(batch, flags & MAIN_ISOLATE_ONLY != 0)?;
            if status == lith_abi::HOT_APPLIED { *epoch = new_epoch; }
            t.send(&frame("dev.hotReceipt", [("id", Uint(id)), ("status", Uint(status)),
                ("hotEpoch", Uint(*epoch)), ("next", next(arena))])?)?;
        }
    }

    pub(super) unsafe fn start(table: *const u8, ctx: IdleContext) {
        if std::env::var("LITH_DEV_HOT").as_deref() == Ok("0") { return; }
        let result = lith_core::inspect::with_endpoint(|endpoint| {
            // SAFETY: the caller supplied the immutable process-lifetime table.
            let symbols = unsafe { jit_exec::symbols(table.cast()) };
            std::thread::spawn(move || {
                let patience = endpoint.is_local().then_some(LOCAL_PATIENCE);
                if let Err(e) = serve(endpoint, symbols, ctx, patience) {
                    eprintln!("[hot] {e}");
                    // Every other connection error is retried: the driver is gone
                    if e.kind() == io::ErrorKind::TimedOut { lith_core::platform::exit(1); }
                }
            });
            Ok(())
        });
        if let Err(e) = result { eprintln!("[hot] invalid dev configuration: {e}"); }
    }

    /// `patience`: give up with `TimedOut` after being without a connection for this long; `None` (a remote device) never does.
    fn serve(endpoint: &Endpoint, symbols: Vec<(Vec<u8>, usize)>, ctx: IdleContext, patience: Option<Duration>) -> io::Result<()> {
        let mut arena = CodeArena::reserve(ARENA_BYTES)?;
        let (mut epoch, mut delay, mut lost) = (0, 100, Instant::now());
        loop {
            let connection = endpoint.connect();
            let connected = connection.is_ok();
            if connected { delay = 100; }
            let result = connection.and_then(|t| session(t, &mut arena, &symbols, &mut epoch,
                |batch, main_only| publish(batch, main_only, ctx)));
            if connected { lost = Instant::now(); }
            match result {
                Err(e) if matches!(e.kind(), io::ErrorKind::UnexpectedEof | io::ErrorKind::BrokenPipe |
                    io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionRefused |
                    io::ErrorKind::ConnectionAborted | io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock |
                    io::ErrorKind::NetworkUnreachable | io::ErrorKind::HostUnreachable) => {
                    if patience.is_some_and(|limit| lost.elapsed() >= limit) {
                        return Err(io::Error::new(io::ErrorKind::TimedOut, "lith watch is gone; the program it started exits"));
                    }
                    std::thread::sleep(Duration::from_millis(delay));
                    delay = (delay * 2).min(5000);
                }
                other => return other,
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use lith_core::dev_transport::Side;
        use std::net::TcpListener;

        fn pair() -> (Transport, Transport) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = format!("tcp://{}", listener.local_addr().unwrap());
            let app = std::thread::spawn(move || Endpoint::parse(&addr, &"09".repeat(32)).unwrap().connect().unwrap());
            let driver = Transport::handshake(listener.accept().unwrap().0, Side::Server, &[9; 32]).unwrap();
            (driver, app.join().unwrap())
        }

        fn start(t: &mut Transport, epoch: u64) -> (u64, u64) {
            hello(t, epoch, vec![255], 17, None)
        }

        fn hello(t: &mut Transport, epoch: u64, name: Vec<u8>, addr: u64, size: Option<usize>) -> (u64, u64) {
            assert_eq!(t.receive().unwrap().unwrap(),
                frame("dev.hello", [("role", text("hot")), ("hotEpoch", Uint(epoch))]).unwrap());
            t.send(&frame("dev.ready", []).unwrap()).unwrap();
            let raw = t.receive().unwrap().unwrap();
            let arena = V::decode(&raw).unwrap();
            assert_eq!(field(&arena, "type").unwrap(), &text("dev.hotArena"));
            if let Some(size) = size { assert_eq!(number(&arena, "size").unwrap(), size as u64); }
            assert_eq!(field(&arena, "symbols").unwrap(), &Array(vec![Array(vec![Bytes(name.into()), Uint(addr)])]));
            (number(&arena, "next").unwrap(), number(&arena, "page").unwrap())
        }

        extern "C" fn two() -> u32 { 2 }
        extern "C" fn wake() { panic!("multi-isolate patch must not be scheduled"); }

        #[test]
        fn hot_transfer_rejects_unknown_flags_before_loading_any_segments() {
            let (mut driver, app) = pair();
            let mut arena = CodeArena::reserve(ARENA_BYTES).unwrap();
            let peer = std::thread::spawn(move || {
                let (addr, page) = start(&mut driver, 0);
                driver.send(&frame("dev.hotBegin", [("id", Uint(1)), ("flags", Uint(!MAIN_ISOLATE_ONLY)),
                    ("hotEpoch", Uint(0)), ("entry", Uint(addr)), ("segments", Array(vec![Array(vec![Uint(addr), Uint(page), Uint(5), Uint(4)])]))]).unwrap()).unwrap();
            });
            let error = session(app, &mut arena, &[(vec![255], 17)], &mut 0,
                |_, _| panic!("invalid flags reached idle")).unwrap_err();
            peer.join().unwrap();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert_eq!(arena.remaining(), ARENA_BYTES);
        }

        #[test]
        fn hot_transfer_refuses_commit_with_live_worker() {
            check_restart(two);
        }

        #[test]
        fn hot_transfer_refuses_commit_before_worker_entry() {
            use crate::{hot, platform::thread::BEFORE_ENTRY, scheduler, worker::Worker};
            let _guard = hot::enter_live_test();
            let _ = scheduler::OBSERVER.set(hot::observe);
            let _main = scheduler::Execution::enter();
            let (ready, paused) = mpsc::channel();
            let (release, resume) = mpsc::channel();
            let parent = std::thread::spawn(move || {
                BEFORE_ENTRY.set(Some(Box::new(move || {
                    ready.send(()).unwrap();
                    let _ = resume.recv();
                })));
                let worker = Worker::spawn(1).unwrap();
                worker.reference.request_exit(0);
                worker.join().unwrap();
            });
            paused.recv_timeout(Duration::from_secs(10)).unwrap();
            // The harness runs this test alone so unrelated workers cannot mask a missing reservation.
            assert!(hot::live_isolates() >= 2, "Worker not counted before entry");
            check_restart(hot::live_isolates);
            release.send(()).unwrap();
            parent.join().unwrap();
        }

        #[test]
        fn local_program_gives_up_only_after_continuous_disconnection() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = Endpoint::parse(&format!("tcp://{}", listener.local_addr().unwrap()), &"09".repeat(32)).unwrap();
            assert!(endpoint.is_local());
            assert!(!Endpoint::parse("tcp://192.0.2.1:1", &"09".repeat(32)).unwrap().is_local());
            let patience = Duration::from_millis(300);
            let app = std::thread::spawn(move || {
                let error = serve(&endpoint, vec![], IdleContext { wake, isolates: two }, Some(patience)).unwrap_err();
                (error.kind(), Instant::now())
            });
            // A session longer than the limit does not count: the wait starts when it ends
            let mut driver = Transport::handshake(listener.accept().unwrap().0, Side::Server, &[9; 32]).unwrap();
            driver.receive().unwrap().unwrap();
            std::thread::sleep(patience * 2);
            let gone = Instant::now();
            drop((driver, listener));
            let (kind, ended) = app.join().unwrap();
            assert_eq!(kind, io::ErrorKind::TimedOut);
            assert!(ended - gone >= patience);
        }

        fn check_restart(isolates: extern "C" fn() -> u32) {
            let (mut driver, app) = pair();
            let mut arena = CodeArena::reserve(ARENA_BYTES).unwrap();
            let peer = std::thread::spawn(move || {
                let (addr, page) = hello(&mut driver, 0, b"slot".to_vec(), 123, Some(ARENA_BYTES));
                // The second batch includes a valid SEG_EH_FRAME in read-only memory.
                for id in [1, 2] {
                    let entry = addr + (id - 1) * page;
                    let mut segments = vec![Array(vec![Uint(entry), Uint(page), Uint(5), Uint(4)])];
                    if id == 2 {
                        segments.push(Array(vec![Uint(entry + page), Uint(page), Uint(1), Uint(4)]));
                        segments.push(Array(vec![Uint(entry + page), Uint(4), Uint(lith_abi::SEG_EH_FRAME as u64), Uint(0)]));
                    }
                    driver.send(&frame("dev.hotBegin", [("id", Uint(id)), ("flags", Uint(0)),
                        ("hotEpoch", Uint(0)), ("entry", Uint(entry)), ("segments", Array(segments))]).unwrap()).unwrap();
                    for i in 0..id { data(&mut driver, id, i * 4, vec![0; 4]); }
                    driver.send(&stream(id, "finished", [("bytes", Uint(id * 4))]).unwrap()).unwrap();
                    assert_eq!(driver.receive().unwrap().unwrap(), frame("dev.hotReceipt", [
                        ("id", Uint(id)), ("status", Uint(HOT_RESTART_ISOLATES)), ("hotEpoch", Uint(0)),
                        ("next", Uint(entry + id * page))]).unwrap());
                }
            });
            let ctx = IdleContext { wake, isolates };
            let error = session(app, &mut arena, &[(b"slot".to_vec(), 123)], &mut 0,
                |batch, main| publish(batch, main, ctx)).unwrap_err();
            peer.join().unwrap();
            assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
        }

        fn begin(t: &mut Transport, id: u64, addr: u64, page: u64, epoch: u64) {
            let segments = Array(vec![
                Array(vec![Uint(addr), Uint(CHUNK as u64 + page), Uint(5), Uint(CHUNK as u64 + 1)]),
                Array(vec![Uint(addr + CHUNK as u64 + page), Uint(page), Uint(3), Uint(2)]),
            ]);
            t.send(&frame("dev.hotBegin", [("id", Uint(id)), ("hotEpoch", Uint(epoch)),
                ("flags", Uint(MAIN_ISOLATE_ONLY)), ("entry", Uint(addr)), ("segments", segments)]).unwrap()).unwrap();
        }

        fn data(t: &mut Transport, id: u64, offset: u64, bytes: Vec<u8>) {
            t.send(&stream(id, "chunk", [("offset", Uint(offset)), ("data", Bytes(bytes.into()))]).unwrap()).unwrap();
        }

        #[test]
        fn hot_stream_receipt_and_reconnect_follow_idle_result() {
            let mut arena = CodeArena::reserve(4 * CHUNK).unwrap();
            let mut epoch = 0;
            for status in [lith_abi::HOT_APPLIED, lith_abi::HOT_ABORTED_INIT] {
                let (mut driver, app) = pair();
                let base = (arena.address() + arena.len() - arena.remaining()) as u64;
                let before = epoch;
                let peer = std::thread::spawn(move || {
                    let (addr, page) = start(&mut driver, before);
                    assert_eq!(addr, base);
                    let id = u64::MAX;
                    begin(&mut driver, id, addr, page, before);
                    data(&mut driver, id, 0, vec![42; CHUNK]);
                    data(&mut driver, id, CHUNK as u64, vec![43]);
                    data(&mut driver, id, CHUNK as u64 + 1, vec![44, 45]);
                    driver.send(&stream(id, "finished", [("bytes", Uint(CHUNK as u64 + 3))]).unwrap()).unwrap();
                    assert_eq!(driver.receive().unwrap().unwrap(), frame("dev.hotReceipt", [
                        ("id", Uint(id)), ("status", Uint(status)), ("hotEpoch", Uint(1)),
                        ("next", Uint(addr + CHUNK as u64 + 2 * page))]).unwrap());
                    driver.send(&frame("dev.run", []).unwrap()).unwrap();
                    driver.send(&frame("dev.close", []).unwrap()).unwrap();
                    driver.close().unwrap();
                });
                session(app, &mut arena, &[(vec![255], 17)], &mut epoch, |batch, main| {
                    assert!(main);
                    assert_eq!(batch.entry() as u64, base);
                    // SAFETY: test owns the committed, readable code and data pages.
                    unsafe {
                        assert_eq!(*batch.entry(), 42);
                        assert_eq!(*batch.entry().add(CHUNK), 43);
                        let data = batch.entry().add(CHUNK + jit_exec::page_size()?);
                        assert_eq!(std::slice::from_raw_parts(data, 3), &[44, 45, 0]);
                    }
                    Ok(status)
                }).unwrap();
                peer.join().unwrap();
                assert_eq!(epoch, 1);
            }
        }

        #[test]
        fn hot_stream_rejects_gap_truncation_and_wrong_finish_before_publication() {
            let mut arena = CodeArena::reserve(6 * CHUNK).unwrap();
            for fault in 0..3 {
                let (mut driver, app) = pair();
                let peer = std::thread::spawn(move || {
                    let (addr, page) = start(&mut driver, 0);
                    begin(&mut driver, 1, addr, page, 0);
                    data(&mut driver, 1, u64::from(fault == 0), vec![1; CHUNK]);
                    if fault == 2 {
                        data(&mut driver, 1, CHUNK as u64, vec![2]);
                        data(&mut driver, 1, CHUNK as u64 + 1, vec![3; 2]);
                        driver.send(&stream(1, "finished", [("bytes", Uint(CHUNK as u64))]).unwrap()).unwrap();
                    }
                });
                let mut epoch = 0;
                let free = arena.remaining();
                assert!(session(app, &mut arena, &[(vec![255], 17)], &mut epoch,
                    |_, _| panic!("invalid stream reached idle")).is_err());
                peer.join().unwrap();
                assert_eq!(epoch, 0);
                assert!(arena.remaining() < free);
            }
        }
    }
}
