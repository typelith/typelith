//! TC-A0 target half. Only the reader owns rx, only the writer owns tx.
//! Materialize owned command leaves on the isolate thread, including bstr.
use super::queue::{Body, Owners, Queue};
use super::{ErrorCode, Event, Owner, Reply, Value as V, VERSION};
use crate::{Fields, ToValue, Value};
use lith_core::dev_link::{Link, MAX_BODY};
use std::{
    io,
    sync::{mpsc::TrySendError, Arc, Once, Weak},
};

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
fn text(s: &str) -> V<'_> {
    V::Text(s.into())
}
fn map<'a>(fields: impl IntoIterator<Item = (&'static str, V<'a>)>) -> V<'a> {
    V::Map(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}
fn frame(kind: &str, fields: V<'_>) -> io::Result<Vec<u8>> {
    let V::Map(mut entries) = fields else {
        return Err(invalid());
    };
    entries.push(("version".into(), V::Uint(VERSION)));
    entries.push(("type".into(), text(kind)));
    V::Map(entries).encode().map_err(|_| invalid())
}

pub(super) fn field<'a>(v: &'a V<'_>, name: &str) -> io::Result<&'a V<'a>> {
    v.get(name).ok_or_else(invalid)
}
fn string<'a>(v: &'a V<'_>, name: &str) -> io::Result<&'a str> {
    match field(v, name)? {
        V::Text(s) => Ok(s),
        _ => Err(invalid()),
    }
}
fn kind<'a>(v: &'a V<'_>) -> io::Result<&'a str> {
    if field(v, "version")? != &V::Uint(VERSION) {
        return Err(invalid());
    }
    string(v, "type")
}

#[derive(Default)]
pub(crate) struct Output {
    queue: Queue,
    /// Held also by a snapshot that is on its way: one at a time, as each holds a graph of the heap.
    snapshot: Arc<()>,
}
impl Output {
    fn send(&self, data: Vec<u8>) -> io::Result<()> {
        let size = data.len();
        self.queue.push(Body::Frame(data), size, None)
    }
    /// What `make` writes when its turn comes; for work that the program's thread need not do.
    pub(crate) fn later(
        &self,
        make: impl FnOnce(&mut dyn FnMut(Vec<u8>) -> io::Result<()>) -> io::Result<()> + Send + 'static,
    ) -> io::Result<()> {
        self.queue.push(Body::Later(Box::new(make)), 256, None)
    }
    #[cfg(test)]
    pub(crate) fn leaving(&self) -> bool {
        self.queue.leaving()
    }
    pub(crate) fn drain(&self) -> bool {
        frame("dev.sync", map([])).is_ok_and(|question| self.queue.drain(question))
    }
    pub(crate) fn end(&self, code: i32) {
        if !self.drain() {
            self.queue.close();
            return;
        }
        self.queue.end([
            frame("dev.exit", map([("code", code.to_value())])).unwrap(),
            frame("dev.close", map([])).unwrap(),
        ]);
    }
    /// A warning on the console of those who enabled it.
    pub(crate) fn lost(&self, owner: &str, count: u64, what: &str) -> io::Result<()> {
        self.send(lost_frame(Some(owner), count, what)?)
    }
    pub(crate) fn reply(&self, owner: &str, id: u64, result: Reply) -> io::Result<()> {
        let packet = |payload| {
            let fields = map([("owner", text(owner)), ("id", V::Uint(id)), payload]);
            frame("dev.reply", fields)
        };
        let payload = match result {
            Ok(v) => ("result", v),
            Err(e) => {
                let mut fields = vec![
                    ("code", V::Negative((!(e.code as i32)) as u64)),
                    ("message", V::Text(e.message.into())),
                ];
                if let Some(data) = e.data {
                    fields.push(("data", data));
                }
                ("error", map(fields))
            }
        };
        // A result the wire cannot hold (it nests at most 64 deep) fails this request, not the connection.
        let refused = |message: &'static str| {
            let code = V::Negative((!(ErrorCode::Internal as i32)) as u64);
            packet(("error", map([("code", code), ("message", text(message))])))
        };
        let mut data = packet(payload).or_else(|_| refused("The result nests too deep to be sent"))?;
        // The transport ends the session over a longer frame.
        if data.len() > MAX_BODY {
            data = refused("The result is too large to be sent")?;
        }
        self.send(data)
    }
    pub(crate) fn snapshot(
        &self,
        owner: &str,
        id: u64,
        graph: crate::snapshot::Snapshot,
        progress: bool,
    ) -> io::Result<()> {
        if Arc::strong_count(&self.snapshot) > 1 {
            return Err(io::ErrorKind::ResourceBusy.into());
        }
        let (owner, pending) = (owner.to_owned(), self.snapshot.clone());
        self.later(move |send| {
            let _pending = pending;
            let mut stream = |event: &str, fields: Vec<(&'static str, V<'_>)>| {
                send(frame(
                    "dev.stream",
                    map([
                        ("owner", text(&owner)),
                        ("id", V::Uint(id)),
                        ("kind", text("heapSnapshot")),
                        ("event", text(event)),
                    ]
                    .into_iter()
                    .chain(fields)),
                )?)
            };
            let mut offset = 0;
            graph.stream(|s| {
                for bytes in s.as_bytes().chunks(super::CHUNK_SIZE) {
                    stream(
                        "chunk",
                        vec![
                            ("offset", V::Uint(offset)),
                            ("data", V::Bytes(bytes.into())),
                        ],
                    )?;
                    offset += bytes.len() as u64;
                }
                Ok(())
            })?;
            if progress {
                stream(
                    "progress",
                    vec![("done", V::Uint(1)), ("total", V::Uint(1))],
                )?;
            }
            stream("finished", vec![("bytes", V::Uint(offset))])
        })
    }
    /// An event that has to arrive: it changes what the client shows as the state of the program.
    pub(crate) fn event(&self, event: Event<'_>) -> io::Result<()> {
        self.queue_event(event, false)
    }
    /// One event of a stream, such as a line of the console: the oldest are left out when the client falls behind.
    pub(crate) fn stream_event(&self, event: Event<'_>) -> io::Result<()> {
        self.queue_event(event, true)
    }
    fn queue_event(&self, event: Event<'_>, lossy: bool) -> io::Result<()> {
        let owners: Owners = match &event.owner {
            Owner::One(s) => vec![Some(s.to_string())],
            Owner::Many(ids) => ids.iter().map(|s| Some(s.to_string())).collect(),
            Owner::All => vec![None],
        };
        let data = event_frame(event)?;
        // An event past the transport's limit is left out, for the same reason as in `reply`.
        if data.len() > MAX_BODY {
            self.queue.lost(owners);
            return Ok(());
        }
        let size = data.len();
        self.queue.push(Body::Frame(data), size, lossy.then_some(owners))
    }
}
pub(crate) fn event_frame(event: Event<'_>) -> io::Result<Vec<u8>> {
    let owner = match event.owner {
        Owner::One(s) => V::Text(s),
        Owner::Many(ids) => V::Array(ids.into_iter().map(V::Text).collect()),
        Owner::All => V::Null,
    };
    frame(
        "dev.event",
        map([
            ("owner", owner),
            ("method", V::Text(event.method)),
            ("params", event.params),
        ]),
    )
}
fn lost_frame(owner: Option<&str>, count: u64, what: &str) -> io::Result<Vec<u8>> {
    let owner = owner.map_or(V::Null, text);
    frame("dev.lost", map([("owner", owner), ("count", V::Uint(count)), ("what", text(what))]))
}
/// The connections of this process.
static OPEN: parking_lot::Mutex<Vec<Weak<Output>>> = parking_lot::Mutex::new(Vec::new());

fn remember(out: &Arc<Output>) {
    static PANIC: Once = Once::new();
    // A panic in a function that generated code calls ends the process; say first what led to it. Such a panic cannot
    // unwind. One that unwinds is caught, or drops the connection on its way out, which waits there.
    PANIC.call_once(|| {
        let report = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            report(info);
            if !info.can_unwind() && !matches!(std::thread::current().name(), Some("inspect-send" | "dev-control")) {
                flush();
            }
        }));
    });
    let mut open = OPEN.lock();
    open.retain(|o| o.strong_count() > 0);
    open.push(Arc::downgrade(out));
}

/// Everything that waits for a client is written, or the client takes nothing.
pub(crate) fn flush() {
    let Some(open) = OPEN.try_lock_for(std::time::Duration::from_secs(1)) else { return };
    let open: Vec<_> = open.iter().filter_map(Weak::upgrade).collect();
    for out in open {
        out.drain();
    }
}

pub(crate) fn connect(
    (mut tx, mut rx): Link,
    thread: u32,
    wake: impl Fn() + Send + 'static,
) -> io::Result<crate::Connection> {
    let current = std::thread::current();
    tx.send(&frame(
        "dev.hello",
        map([
            ("role", text("isolate")),
            ("thread", V::Uint(thread.into())),
            ("name", text(current.name().unwrap_or_default())),
            ("url", text("")),
            ("hotEpoch", V::Uint(lith_core::hot_hook::hot_epoch())),
        ]),
    )?)?;
    let ready = rx.receive()?.ok_or_else(invalid)?;
    if kind(&V::decode(&ready).map_err(|_| invalid())?)? != "dev.ready" {
        return Err(invalid());
    }
    let out = Arc::new(Output::default());
    out.queue.open(tx.stopper()?);
    let writer = out.clone();
    remember(&out);
    let sending = out.clone();
    std::thread::Builder::new()
        .name("inspect-send".into())
        .spawn(move || sending.queue.send_all(tx, |owner, count| lost_frame(owner, count, "events")))?;
    let network = crate::network::Network::install(thread, writer.clone())?;
    let (sender, commands) = std::sync::mpsc::sync_channel(16);
    std::thread::Builder::new()
        .name("dev-control".into())
        .spawn(move || {
            let mut running = false;
            'receive: while let Ok(Some(mut bytes)) = rx.receive() {
                let Ok(v) = V::decode(&bytes) else { break };
                match kind(&v) {
                    Ok("dev.close") => {
                        let _ = rx.receive();
                        break;
                    }
                    Ok("dev.run") if !running => running = true,
                    Ok("dev.command") => {}
                    Ok("dev.synced") => {
                        out.queue.answered();
                        continue;
                    }
                    _ => break,
                }
                // The answer that an ending program waits for comes after commands that it will not take any more.
                loop {
                    match sender.try_send(bytes) {
                        Ok(()) => break,
                        Err(TrySendError::Disconnected(_)) => break 'receive,
                        Err(TrySendError::Full(_)) if out.queue.leaving() => break,
                        Err(TrySendError::Full(back)) => {
                            bytes = back;
                            std::thread::sleep(std::time::Duration::from_millis(1));
                        }
                    }
                }
                wake();
            }
            out.queue.close();
            drop(sender);
            wake();
        })?;
    Ok(crate::Connection {
        exit_code: 0,
        writer,
        network,
        commands,
        thread,
    })
}

// Decode for owner-thread dispatch, including $0.
pub(crate) fn command(bytes: &[u8], thread: u32) -> io::Result<Value> {
    let v = V::decode(bytes).map_err(|_| invalid())?;
    match kind(&v)? {
        "dev.run" => return Ok(crate::value!("run")),
        "dev.command" => {}
        _ => return Err(invalid()),
    }
    let V::Uint(id) = *field(&v, "id")? else {
        return Err(invalid());
    };
    let owner = string(&v, "owner")?;
    let method = string(&v, "method")?;
    let params = field(&v, "params")?;
    // Context ids belong to the gateway, not the OS thread. The same
    // thread can acquire a new context after a hot restart. A trusted
    // evaluator supplies its private code batch outside public CDP params.
    let context = match v.get("context") {
        Some(V::Uint(id)) => *id,
        None => thread.into(),
        _ => return Err(invalid()),
    };
    let mut packet =
        crate::value!({"owner":owner,"context":context,"method":method,"params":params});
    if id != 0 {
        *packet.slot("id") = V::Uint(id);
    }
    if let Some(evaluation) = v.get("evaluation") {
        if !matches!(method, "Debugger.evaluateOnCallFrame" | "Runtime.evaluate")
            || !matches!(evaluation, V::Map(_))
            || id == 0
        {
            return Err(invalid());
        }
        *packet.slot("evaluation") = evaluation.to_value();
    }
    Ok(packet)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lith_dev_transport::transport::{Endpoint, Side, Transport};
    // A panic in any test asks every connection of the process whether all was read.
    use crate::tests::next;
    #[test]
    fn private_evaluation_and_context_are_separate_from_client_parameters() {
        let request = |id, method: &'static str| {
            map([
                ("owner", text("worker")),
                ("context", V::Uint(73)),
                ("id", V::Uint(id)),
                ("method", text(method)),
                ("params", map([("evaluation", text("untrusted"))])),
            ])
        };
        let control = frame("dev.command", request(0, "disconnect")).unwrap();
        let packet = command(&control, 42).unwrap();
        assert_eq!(packet.get("id"), None);
        assert_eq!(packet.get("evaluation"), None);
        assert_eq!(packet.field("context"), &V::Uint(73));
        let mut eval = request(8, "Runtime.evaluate");
        *eval.slot("evaluation") = map([("code", V::Bytes((&b"\x80"[..]).into()))]);
        let packet = command(&frame("dev.command", eval.clone()).unwrap(), 42).unwrap();
        assert_eq!(packet.field("id"), &V::Uint(8));
        assert_eq!(packet.field("evaluation"), eval.field("evaluation"));
        assert!(command(&frame("dev.ready", eval).unwrap(), 42).is_err());
    }

    #[test]
    fn duplicate_run_terminates_the_isolate_channel() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = Endpoint::parse(
            &format!("tcp://{}", listener.local_addr().unwrap()),
            &"07".repeat(32),
        )
        .unwrap();
        let peer = std::thread::spawn(move || {
            let mut tx =
                Transport::handshake(listener.accept().unwrap().0, Side::Server, &[7; 32]).unwrap();
            let bytes = tx.receive().unwrap().unwrap();
            assert_eq!(kind(&V::decode(&bytes).unwrap()).unwrap(), "dev.hello");
            for kind in ["dev.ready", "dev.run", "dev.run"] {
                tx.send(&frame(kind, map([])).unwrap()).unwrap();
            }
        });
        let c = connect(endpoint.connect().unwrap().split().unwrap(), 42, || {}).unwrap();
        assert_eq!(c.next_command(true).unwrap().unwrap().as_str(), Some("run"));
        assert_eq!(
            c.next_command(true).unwrap_err().kind(),
            io::ErrorKind::BrokenPipe
        );
        peer.join().unwrap();
    }

    #[test]
    fn a_reply_that_cannot_be_framed_is_an_error_and_the_session_goes_on() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = Endpoint::parse(
            &format!("tcp://{}", listener.local_addr().unwrap()),
            &"07".repeat(32),
        )
        .unwrap();
        let peer = std::thread::spawn(move || {
            let mut tx =
                Transport::handshake(listener.accept().unwrap().0, Side::Server, &[7; 32]).unwrap();
            tx.receive().unwrap().unwrap();
            tx.send(&frame("dev.ready", map([])).unwrap()).unwrap();
            for (id, outcome) in [(7, "error"), (8, "result"), (9, "error"), (10, "result")] {
                let reply = next(&mut tx).unwrap();
                assert_eq!(reply.field("id").as_u64(), Some(id));
                assert!(matches!(reply.field(outcome), crate::Value::Map(_)));
            }
        });
        let c = connect(endpoint.connect().unwrap().split().unwrap(), 42, || {}).unwrap();
        let mut deep = map([]);
        for _ in 0..64 {
            deep = V::Array(vec![deep]);
        }
        c.reply("x", 7, Ok(deep)).unwrap();
        c.reply("x", 8, Ok(map([]))).unwrap();
        c.reply("x", 9, Ok(V::Text("a".repeat(MAX_BODY + 1).into()))).unwrap();
        c.reply("x", 10, Ok(map([]))).unwrap();
        peer.join().unwrap();
    }

    #[test]
    fn isolate_command_before_run_and_binary_snapshot() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = Endpoint::parse(
            &format!("tcp://{}", listener.local_addr().unwrap()),
            &"07".repeat(32),
        )
        .unwrap();
        let peer = std::thread::spawn(move || {
            let mut tx =
                Transport::handshake(listener.accept().unwrap().0, Side::Server, &[7; 32]).unwrap();
            let recv = |tx: &mut Transport| loop {
                let bytes = tx.receive().unwrap().unwrap();
                if kind(&V::decode(&bytes).unwrap()).unwrap() != "dev.sync" {
                    break bytes;
                }
                tx.send(&frame("dev.synced", map([])).unwrap()).unwrap();
            };
            let hello = recv(&mut tx);
            let hello = V::decode(&hello).unwrap();
            assert_eq!(kind(&hello).unwrap(), "dev.hello");
            assert_eq!(string(&hello, "role").unwrap(), "isolate");
            assert_eq!(field(&hello, "thread").unwrap(), &V::Uint(42));
            tx.send(&frame("dev.ready", map([])).unwrap()).unwrap();
            tx.send(
                &frame(
                    "dev.command",
                    map([
                        ("owner", text("x")),
                        ("id", V::Uint(7)),
                        ("method", text("HeapProfiler.takeHeapSnapshot")),
                        ("params", map([("blob", V::Bytes((&b"\0\xff"[..]).into()))])),
                    ]),
                )
                .unwrap(),
            )
            .unwrap();
            tx.send(&frame("dev.run", map([])).unwrap()).unwrap();
            let mut bytes = Vec::new();
            loop {
                let data = recv(&mut tx);
                let v = V::decode(&data).unwrap();
                assert_eq!(kind(&v).unwrap(), "dev.stream");
                assert_eq!(string(&v, "owner").unwrap(), "x");
                match string(&v, "event").unwrap() {
                    "chunk" => {
                        assert_eq!(field(&v, "offset").unwrap(), &V::Uint(bytes.len() as u64));
                        let V::Bytes(chunk) = field(&v, "data").unwrap() else {
                            panic!()
                        };
                        bytes.extend_from_slice(chunk);
                    }
                    "finished" => {
                        assert_eq!(field(&v, "bytes").unwrap(), &V::Uint(bytes.len() as u64));
                        break;
                    }
                    _ => panic!(),
                }
            }
            assert!(matches!(
                crate::json::parse(std::str::from_utf8(&bytes).unwrap())
                    .unwrap()
                    .field("snapshot"),
                V::Map(_)
            ));
            for expected in ["dev.reply", "dev.exit", "dev.close"] {
                let bytes = recv(&mut tx);
                let packet = V::decode(&bytes).unwrap();
                assert_eq!(kind(&packet).unwrap(), expected);
                if expected == "dev.exit" {
                    assert_eq!(packet.field("code").as_i64(), Some(-42));
                }
            }
            assert_eq!(tx.receive().unwrap(), None);
        });
        let mut c = connect(endpoint.connect().unwrap().split().unwrap(), 42, || {}).unwrap();
        let cmd = c.next_command(true).unwrap().unwrap();
        assert_eq!(
            cmd.field("params").field("blob"),
            &V::Bytes(vec![0, 255].into())
        );
        assert_eq!(cmd.field("context"), &crate::value!(42));
        assert_eq!(
            cmd.field("method"),
            &crate::value!("HeapProfiler.takeHeapSnapshot")
        );
        c.snapshot("x", 7, crate::snapshot::Snapshot::new(), false)
            .unwrap();
        c.reply("x", 7, Ok(map([]))).unwrap();
        assert_eq!(c.next_command(true).unwrap().unwrap().as_str(), Some("run"));
        c.set_exit_code(-42);
        drop(c);
        peer.join().unwrap();
    }
}
