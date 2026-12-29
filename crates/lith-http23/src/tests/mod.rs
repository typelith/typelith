//! Both protocols without TS: a small server whose handler is Rust, and what only this level can observe or inject.
use crate::{
    body::{Body, Incoming, Outbound, Part},
    carrier::{ByteStream, Peer},
    exchange::{self, Answer, Client, Limits, Reply, Served, PENDING},
    fault::{Fault, Latch},
    h2, local,
};
use bytes::Bytes;
use std::{future::Future, sync::{atomic::AtomicUsize, Arc}, time::Duration};
use tokio::{io::AsyncReadExt, sync::mpsc};
use tokio_util::sync::CancellationToken;

mod h2_streams;
mod h3_streams;
mod listeners;

/// Counts, for the test of what a connection keeps.
#[global_allocator]
static HEAP: &stats_alloc::StatsAlloc<std::alloc::System> = &stats_alloc::INSTRUMENTED_SYSTEM;

pub(crate) const LIMITS: Limits = Limits {
    stream_window: 256 << 10,
    connection_window: 4 << 20,
    streams: 1024,
    connections: 64,
    body: u64::MAX,
    keep_alive: Duration::ZERO,
    idle: Duration::from_secs(5),
    connect: Duration::from_secs(5),
};

pub(crate) fn run(test: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap()
        .block_on(async { tokio::time::timeout(Duration::from_secs(60), test).await.expect("the test hung") });
}

pub(crate) async fn within<T>(what: &str, work: impl Future<Output = T>) -> T {
    match tokio::time::timeout(Duration::from_secs(10), work).await {
        Ok(value) => value,
        Err(_) => panic!("{what}: nothing within 10 s"),
    }
}

/// Serves one byte stream; requests come out of the channel.
pub(crate) fn serve_h2(io: ByteStream, limits: Limits) -> (mpsc::Receiver<Served>, h2::Stop, tokio::task::JoinHandle<Option<Fault>>) {
    let (tx, rx) = mpsc::channel(PENDING);
    let stop = h2::Stop::default();
    let accept = Box::new(local::Single(Some((io, Peer::Stream { label: "test".into() }))));
    (rx, stop.clone(), tokio::spawn(h2::serve(accept, limits, tx, stop)))
}

pub(crate) async fn pair(limits: Limits) -> (Client, mpsc::Receiver<Served>, h2::Stop, tokio::task::JoinHandle<Option<Fault>>) {
    let (near, far) = tokio::io::duplex(64 << 10);
    let (served, stop, server) = serve_h2(Box::new(far), limits);
    (Arc::new(h2::Client::connect(Box::new(near), Peer::Stdio, &limits).await.unwrap()) as Client, served, stop, server)
}

pub(crate) struct Exchange {
    pub cancelled: CancellationToken,
    pub ended: Latch,
}

/// Starts a request; the answer comes from the returned task.
pub(crate) fn request(client: &Client, method: &str, path: &str, body: Outbound) -> (Exchange, tokio::task::JoinHandle<Result<Answer, Fault>>) {
    let head = http::Request::builder().method(method).uri(format!("https://test{path}")).body(()).unwrap();
    let exchange = Exchange { cancelled: CancellationToken::new(), ended: Latch::default() };
    let work = exchange::call(client.clone(), head, body, exchange.cancelled.clone(), exchange.ended.clone());
    (exchange, tokio::spawn(work))
}

pub(crate) fn reply(served: &mut Served, status: u16, body: Outbound) {
    let head = http::Response::builder().status(status).body(()).unwrap();
    served.permit = None;
    let _ = served.reply.take().unwrap().send(Reply { head, body });
}

async fn wait_for_senders(queue: &mpsc::Receiver<Served>, count: usize) {
    within("the queue's senders", async {
        while queue.sender_strong_count() != count {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }).await;
}

async fn check_full_queue(queue: &mut mpsc::Receiver<Served>, clients: &[Client]) {
    let live = &clients[0];
    for _ in 0..PENDING {
        let _ = request(live, "GET", "/queued", Outbound::Empty);
    }
    within("a full queue", async {
        while queue.len() != PENDING {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }).await;
    // Each waiter holds one sender in addition to the listener and each connection.
    let mut owners = 1 + clients.len();
    wait_for_senders(queue, owners).await;
    let (x, reset) = request(live, "GET", "/reset", Outbound::Empty);
    wait_for_senders(queue, owners + 1).await;
    x.cancelled.cancel();
    assert!(within("the reset", reset).await.unwrap().is_err());
    wait_for_senders(queue, owners).await;
    for client in &clients[1..] {
        let (_x, pending) = request(client, "GET", "/gone", Outbound::Empty);
        wait_for_senders(queue, owners + 1).await;
        client.close(true);
        assert!(within("the disconnect", pending).await.unwrap().is_err());
        owners -= 1;
        wait_for_senders(queue, owners).await;
    }
    let (_x, last) = request(live, "GET", "/last", Outbound::Empty);
    for _ in 0..PENDING {
        let mut one = queue.recv().await.unwrap();
        assert!(one.url.ends_with("/queued"));
        reply(&mut one, 204, Outbound::Empty);
    }
    let mut one = within("the live request", queue.recv()).await.unwrap();
    assert!(one.url.ends_with("/last"));
    reply(&mut one, 204, Outbound::Empty);
    assert_eq!(within("the answer", last).await.unwrap().unwrap().status, 204);
    assert!(queue.is_empty());
}

pub(crate) fn stream(body: Body) -> Incoming {
    match body {
        Body::Stream(body) => body,
        Body::Whole(data) => panic!("a whole body of {} bytes", data.len()),
        Body::Empty => panic!("an empty body"),
    }
}
pub(crate) async fn collect(body: Body) -> Result<Vec<u8>, String> {
    match body {
        Body::Empty => Ok(Vec::new()),
        Body::Whole(data) => Ok(data.into()),
        Body::Stream(body) => {
            let mut all = Vec::new();
            body.reader(None).read_to_end(&mut all).await.map(|_| all).map_err(|e| e.to_string())
        }
    }
}

/// An endless body; counts the pieces the protocol took.
pub(crate) fn endless() -> (Outbound, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let (tx, rx) = mpsc::channel(1);
    let taken = Arc::new(AtomicUsize::new(0));
    let count = taken.clone();
    let task = tokio::spawn(async move {
        while tx.send(Part::Data(Bytes::from_static(&[7; 16384]))).await.is_ok() {
            count.fetch_add(16384, std::sync::atomic::Ordering::Relaxed);
        }
    });
    (Outbound::Stream(rx), taken, task)
}
