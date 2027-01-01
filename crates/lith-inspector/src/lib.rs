//! A session owns the connection from enter until execution ends.
//! The receiver has no access to isolate memory.
#![forbid(unsafe_code)]
// A panic hook tells a panic that somebody catches from one that ends the process.
#![feature(panic_can_unwind)]
use std::{
    io,
    sync::{
        mpsc::{Receiver, TryRecvError},
        Arc,
    },
};
pub mod dev;
pub mod json;
pub mod network;
pub mod profile;
pub mod snapshot;
#[cfg(feature = "lapis")]
mod ui;
mod value;
pub use value::{Fields, ToValue, Value};

use dev::rpc::{self, Output};

/// For an end of the process that drops no `Connection`, such as `process.exit()`: writes what waits for any client.
pub fn flush() {
    rpc::flush();
}

pub struct Connection {
    thread: u32,
    exit_code: i32,
    writer: Arc<Output>,
    pub network: network::Network,
    commands: Receiver<Vec<u8>>,
}

pub fn attach(thread: u32, wake: impl Fn() + Send + 'static) -> io::Result<Option<Connection>> {
    lith_core::dev_link::open()?.map(|link| rpc::connect(link, thread, wake)).transpose()
}

impl Connection {
    pub fn set_exit_code(&mut self, code: i32) {
        self.exit_code = code;
    }
    pub fn next_command(&self, wait: bool) -> io::Result<Option<Value>> {
        let bytes = if wait {
            self.commands
                .recv()
                .map_err(|_| io::ErrorKind::BrokenPipe)?
        } else {
            match self.commands.try_recv() {
                Ok(bytes) => bytes,
                Err(TryRecvError::Empty) => return Ok(None),
                Err(TryRecvError::Disconnected) => return Err(io::ErrorKind::BrokenPipe.into()),
            }
        };
        rpc::command(&bytes, self.thread).map(Some)
    }

    pub fn sink(&self) -> Arc<dyn dev::EventSink> {
        self.writer.clone()
    }
    pub fn event(&self, event: dev::Event<'static>) -> io::Result<()> {
        self.writer.event(event)
    }
    /// An event of a stream; see `Output::stream_event`.
    pub fn stream_event(&self, event: dev::Event<'static>) -> io::Result<()> {
        self.writer.stream_event(event)
    }
    /// Says on the console of `owner` that `count` of `what` were not kept.
    pub fn lost(&self, owner: &str, count: u64, what: &str) -> io::Result<()> {
        self.writer.lost(owner, count, what)
    }
    pub fn snapshot(
        &self,
        owner: &str,
        id: u64,
        graph: snapshot::Snapshot,
        progress: bool,
    ) -> io::Result<()> {
        self.writer.snapshot(owner, id, graph, progress)
    }
    pub fn reply(&self, owner: &str, id: u64, result: dev::Reply) -> io::Result<()> {
        self.writer.reply(owner, id, result)
    }
}

impl dev::EventSink for Output {
    fn send(&self, event: dev::Event<'static>) -> Result<(), dev::RpcError> {
        self.event(event)
            .map_err(|e| dev::RpcError::new(dev::ErrorCode::State, e.to_string()))
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.network.close();
        self.writer.end(self.exit_code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lith_dev_transport::transport::{Endpoint, Side, Transport};
    use std::net::TcpListener;

    pub(super) fn setup() -> (TcpListener, Endpoint) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("tcp://{}", listener.local_addr().unwrap());
        (listener, Endpoint::parse(&addr, &"07".repeat(32)).unwrap())
    }

    /// The next packet but for the question whether everything was read, which is answered.
    pub(super) fn next(peer: &mut Transport) -> Option<Value> {
        loop {
            let bytes = peer.receive().ok()??;
            let packet = dev::Value::decode(&bytes).unwrap().to_value();
            if packet.field("type").as_str() != Some("dev.sync") {
                return Some(packet);
            }
            answer(peer, "dev.synced");
        }
    }
    pub(super) fn answer(peer: &mut Transport, kind: &str) {
        // The program may have gone in the meantime.
        let _ = peer.send(&value!({"version":1,"type":kind}).encode().unwrap());
    }

    pub(super) fn receive(peer: &mut Transport) -> Value {
        next(peer).unwrap()
    }

    pub(super) fn accept(listener: TcpListener, thread: u32) -> Transport {
        let mut peer =
            Transport::handshake(listener.accept().unwrap().0, Side::Server, &[7; 32]).unwrap();
        let hello = receive(&mut peer);
        assert_eq!(hello.field("type").as_str(), Some("dev.hello"));
        assert_eq!(hello.field("role").as_str(), Some("isolate"));
        assert_eq!(hello.field("thread").as_u64(), Some(thread.into()));
        peer.send(&value!({"version":1,"type":"dev.ready"}).encode().unwrap())
            .unwrap();
        peer
    }

    pub(super) fn run(peer: &mut Transport) {
        peer.send(&value!({"version":1,"type":"dev.run"}).encode().unwrap())
            .unwrap();
    }

    pub(super) fn close(peer: &mut Transport) {
        assert_eq!(receive(peer).field("type").as_str(), Some("dev.close"));
        assert_eq!(peer.receive().unwrap(), None);
    }

    #[test]
    fn startup_latch_and_exit() {
        let (listener, endpoint) = setup();
        let task = std::thread::spawn(move || {
            let c = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 7, || {}).unwrap();
            assert_eq!(c.next_command(true).unwrap().unwrap().as_str(), Some("run"));
            c
        });
        let mut peer = accept(listener, 7);
        assert!(!task.is_finished());
        run(&mut peer);
        let connection = task.join().unwrap();
        let sink = connection.sink();
        // The end waits for the peer, which this thread is.
        let dropping = std::thread::spawn(move || drop(connection));
        let exit = receive(&mut peer);
        assert_eq!(exit.field("type").as_str(), Some("dev.exit"));
        assert_eq!(exit.field("code").as_i64(), Some(0));
        close(&mut peer);
        dropping.join().unwrap();
        assert!(sink
            .send(dev::Event::new(None, "late", value!({})))
            .is_err());
    }

    #[test]
    fn rejects_unauthenticated_public_tcp_and_unknown_schemes() {
        for endpoint in ["tcp:192.0.2.1:9229", "fd:3"] {
            assert!(matches!(
                Endpoint::parse(endpoint, &"07".repeat(32)),
                Err(e) if e.kind() == io::ErrorKind::InvalidData
            ));
        }
        for endpoint in ["tcp://192.0.2.1:9229", "tcp://127.0.0.1:9229"] {
            assert!(Endpoint::parse(endpoint, "").is_err());
        }
    }
}

#[cfg(test)]
mod network_tests {
    use super::tests::{accept, close, receive, run, setup};
    use super::*;
    use network::{Capture, FileTransfer};

    #[test]
    fn dropped_stream_failure_and_kernel_writes_have_one_terminal() {
        let (listener, endpoint) = setup();
        let task = std::thread::spawn(move || {
            let mut peer = accept(listener, 44);
            run(&mut peer);
            let mut events = Vec::new();
            loop {
                let packet = receive(&mut peer);
                if packet.field("type").as_str() == Some("dev.exit") {
                    close(&mut peer);
                    return events;
                }
                assert_eq!(packet.field("type").as_str(), Some("dev.event"));
                events.push(packet);
            }
        });
        let connection = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 44, || {}).unwrap();
        assert_eq!(
            connection.next_command(true).unwrap().unwrap().as_str(),
            Some("run")
        );
        let n = &connection.network;
        n.command("client", "Network.enable", &value!({})).unwrap();
        let mut stream =
            Capture::begin(None, "GET", "http://localhost/stream", &[], "follow".into()).unwrap();
        let stream_id = stream.id();
        stream.head(200, "OK", value!({}));
        stream.data(b"partial");
        drop(stream);
        assert_eq!(
            n.command(
                "client",
                "Network.getResponseBody",
                &value!({"requestId":stream_id}),
            )
            .unwrap_err()
            .code,
            dev::ErrorCode::Unavailable,
        );
        let error =
            Capture::begin(None, "GET", "http://localhost/error", &[], "follow".into()).unwrap();
        error.fail("read error");
        let mut file = FileTransfer::new("GET", "/file", 206, 10).unwrap();
        file.sent(3);
        file.sent(7);
        drop(file);
        let mut short = FileTransfer::new("GET", "/short", 200, 20).unwrap();
        short.sent(4);
        drop(short);
        drop(connection);
        let events = task.join().unwrap();
        let terminal: Vec<_> = events
            .iter()
            .filter(|e| {
                matches!(
                    e.field("method").as_str(),
                    Some("Network.loadingFinished" | "Network.loadingFailed")
                )
            })
            .collect();
        assert_eq!(terminal.len(), 4);
        assert_eq!(terminal[0].field("params").field("canceled"), &value!(true));
        assert_eq!(
            terminal[1].field("params").field("errorText"),
            &value!("read error")
        );
        assert_eq!(
            terminal[2].field("params").field("encodedDataLength"),
            &value!(10)
        );
        assert_eq!(
            terminal[3].field("method"),
            &value!("Network.loadingFailed")
        );
        let id = terminal[2].field("params").field("requestId");
        assert!(events
            .iter()
            .all(|e| e.field("owner") == &value!(["client"])));
        assert_eq!(
            events
                .iter()
                .filter(|e| e.field("params").field("requestId") == id
                    && e.field("method").as_str() == Some("Network.dataReceived"))
                .count(),
            2
        );
    }

    #[test]
    fn a_client_that_comes_during_a_request_sees_nothing_of_it() {
        let (listener, endpoint) = setup();
        let task = std::thread::spawn(move || {
            let mut peer = accept(listener, 45);
            run(&mut peer);
            let mut events = Vec::new();
            loop {
                let packet = receive(&mut peer);
                if packet.field("type").as_str() == Some("dev.exit") {
                    close(&mut peer);
                    return events;
                }
                events.push(packet);
            }
        });
        let connection = rpc::connect(endpoint.connect().unwrap().split().unwrap(), 45, || {}).unwrap();
        connection.next_command(true).unwrap();
        let n = &connection.network;
        let begin = || Capture::begin(None, "GET", "http://localhost/", &[], "follow".into());
        assert!(begin().is_none(), "nobody listens");
        n.command("early", "Network.enable", &value!({})).unwrap();
        let mut request = begin().unwrap();
        n.command("late", "Network.enable", &value!({})).unwrap();
        request.head(200, "OK", value!({}));
        request.data(b"body");
        let message = request.messages();
        request.finish();
        message("message".into(), "1".into(), "of the request".into());
        drop(connection);
        let events = task.join().unwrap();
        assert!(events.len() >= 5);
        for event in &events {
            assert_eq!(event.field("owner"), &value!(["early"]), "{:?}", event.field("method"));
        }
    }
}

#[cfg(test)]
mod stall_tests;
